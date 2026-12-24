import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { translateWithClaudeCli } from './translator';
import { XClient } from './xClient';

export class XFeedViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'vsX.feedView';

  private view?: vscode.WebviewView;
  private autoLoadMedia: boolean;
  private currentVariant: 'for_you' | 'following' = 'for_you';

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly client: XClient,
    private readonly onImportCookie: (mode?: 'quick' | 'clipboard' | 'file' | 'detected') => Promise<void>,
    private readonly getDetectedCookieFile: () => string | null
  ) {
    // Default false: never auto-load avatars/images/videos unless clicked
    this.autoLoadMedia = this.context.globalState.get<boolean>('vsX.autoLoadMedia', false);
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [],
    };
    webviewView.webview.html = this.getHtml();

    webviewView.webview.onDidReceiveMessage(async msg => {
      switch (msg?.type) {
        case 'ready':
          this.syncState();
          if (this.client.hasCookies()) {
            await this.loadFeed(this.currentVariant);
          }
          break;
        case 'switchVariant':
          if (msg.variant === 'for_you' || msg.variant === 'following') {
            this.currentVariant = msg.variant;
            await this.loadFeed(this.currentVariant);
          }
          break;
        case 'refresh':
          await this.refresh();
          break;
        case 'loadMore':
          await this.loadMore();
          break;
        case 'openPost':
          if (typeof msg.id === 'string') {
            await this.loadPostDetail(msg.id, msg.viewId);
          }
          break;
        case 'openProfile':
          if (typeof msg.username === 'string') {
            await this.loadProfile(msg.username, msg.viewId);
          }
          break;
        case 'loadMoreProfile':
          if (typeof msg.username === 'string' && typeof msg.cursor === 'string') {
            await this.loadMoreProfile(msg.username, msg.cursor, msg.viewId);
          }
          break;
        case 'openExternal':
          if (
            typeof msg.url === 'string' &&
            (msg.url.startsWith('https://x.com/') || msg.url.startsWith('https://twitter.com/'))
          ) {
            await vscode.env.openExternal(vscode.Uri.parse(msg.url));
          }
          break;
        case 'copyText':
          if (typeof msg.text === 'string' && msg.text.length > 0) {
            await vscode.env.clipboard.writeText(msg.text);
          }
          break;
        case 'toggleStealth':
          await this.toggleStealth();
          break;
        case 'selectModel':
          await vscode.commands.executeCommand('vsX.selectClaudeModel');
          break;
        case 'translateText':
          if (typeof msg.text === 'string' && typeof msg.reqId === 'string') {
            const cfg = vscode.workspace.getConfiguration('vsX');
            const model = cfg.get<string>('claudeModel', 'haiku');
            const customPath = cfg.get<string>('claudePath', '');
            try {
              const translated = await translateWithClaudeCli(msg.text, model, customPath);
              this.postMessage({ type: 'translationDone', reqId: msg.reqId, translated, model });
            } catch (err: any) {
              this.postMessage({
                type: 'translationError',
                reqId: msg.reqId,
                message: err?.message || '翻譯失敗',
              });
            }
          }
          break;
        case 'importCookie':
          await this.onImportCookie(msg.mode);
          break;
        case 'loadImage':
          if (typeof msg.url === 'string' && typeof msg.reqId === 'string') {
            try {
              const dataUrl = await this.client.fetchImageDataUrl(msg.url);
              this.postMessage({ type: 'imageLoaded', reqId: msg.reqId, dataUrl });
            } catch {
              this.postMessage({ type: 'imageError', reqId: msg.reqId });
            }
          }
          break;
      }
    });
  }

  public syncState(): void {
    const detected = this.getDetectedCookieFile();
    const claudeModel = vscode.workspace.getConfiguration('vsX').get<string>('claudeModel', 'haiku');
    this.postMessage({
      type: 'state',
      hasCookies: this.client.hasCookies(),
      autoLoadMedia: this.autoLoadMedia,
      variant: this.currentVariant,
      claudeModel,
      detectedCookieName: detected ? detected.split(/[\\/]/).pop() : null,
    });
  }

  public async toggleStealth(): Promise<void> {
    this.autoLoadMedia = !this.autoLoadMedia;
    await this.context.globalState.update('vsX.autoLoadMedia', this.autoLoadMedia);
    this.syncState();
  }

  public async refresh(): Promise<void> {
    this.syncState();
    if (!this.client.hasCookies()) return;
    await this.loadFeed(this.currentVariant);
  }

  private async loadFeed(variant: 'for_you' | 'following'): Promise<void> {
    if (!this.client.hasCookies()) {
      this.syncState();
      return;
    }
    this.postMessage({ type: 'loading', target: 'feed' });
    try {
      const data = await this.client.fetchFeed(variant);
      this.postMessage({
        type: 'feedData',
        variant,
        chains: data.chains,
        hasNextPage: data.hasNextPage,
        isLoggedIn: data.isLoggedIn,
      });
    } catch (err: any) {
      this.postMessage({
        type: 'error',
        target: 'feed',
        message: err?.message || '載入 X 時間軸失敗',
      });
    }
  }

  private async loadMore(): Promise<void> {
    if (!this.client.hasCookies()) return;
    this.postMessage({ type: 'loading', target: 'more' });
    try {
      const more = await this.client.fetchMoreFeed();
      this.postMessage({
        type: 'moreFeedData',
        chains: more.chains,
        hasNextPage: more.hasNextPage,
      });
    } catch (err: any) {
      this.postMessage({
        type: 'error',
        target: 'more',
        message: err?.message || '載入下一頁失敗',
      });
    }
  }

  // viewId is echoed back so a late reply lands in the view that asked for it
  private async loadPostDetail(tweetId: string, viewId: unknown): Promise<void> {
    if (!this.client.hasCookies()) return;
    try {
      const detail = await this.client.fetchTweetDetail(tweetId);
      this.postMessage({
        type: 'postDetailData',
        viewId,
        detail,
      });
    } catch (err: any) {
      this.postMessage({
        type: 'error',
        target: 'detail',
        viewId,
        message: err?.message || '載入推文串失敗',
      });
    }
  }

  private async loadProfile(username: string, viewId: unknown): Promise<void> {
    try {
      const [profile, posts] = await Promise.all([
        this.client.fetchUserProfile(username),
        this.client.fetchUserPosts(username, null),
      ]);
      this.postMessage({ type: 'profileData', viewId, profile, ...posts });
    } catch (err: any) {
      this.postMessage({
        type: 'error',
        target: 'detail',
        viewId,
        message: err?.message || '載入個人頁失敗',
      });
    }
  }

  private async loadMoreProfile(username: string, cursor: string, viewId: unknown): Promise<void> {
    try {
      const posts = await this.client.fetchUserPosts(username, cursor);
      this.postMessage({ type: 'moreProfileData', viewId, ...posts });
    } catch (err: any) {
      this.postMessage({
        type: 'error',
        target: 'moreProfile',
        viewId,
        message: err?.message || '載入下一頁失敗',
      });
    }
  }

  private postMessage(message: unknown): void {
    this.view?.webview.postMessage(message);
  }

  private getHtml(): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    return /* html */ `<!DOCTYPE html>
<html lang="zh-TW">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src https://*.twimg.com; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  :root {
    color-scheme: light dark;
  }
  * {
    box-sizing: border-box;
  }
  body {
    margin: 0;
    padding: 0;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    line-height: 1.5;
  }
  button {
    font-family: inherit;
    font-size: 12px;
    cursor: pointer;
    border: none;
    background: none;
    color: inherit;
  }
  .topbar {
    position: sticky;
    top: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 10px;
    background: var(--vscode-sideBar-background);
    border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
  }
  .tabs {
    display: flex;
    gap: 4px;
  }
  .top-actions {
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .tab {
    padding: 3px 8px;
    border-radius: 3px;
    color: var(--vscode-descriptionForeground);
  }
  .tab:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-toolbar-hoverBackground);
  }
  .tab.active {
    color: var(--vscode-foreground);
    font-weight: 600;
    background: var(--vscode-toolbar-activeBackground, rgba(128,128,128,0.18));
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 3px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
  }
  .pill.on {
    color: var(--vscode-textLink-foreground);
    border-color: var(--vscode-textLink-foreground);
  }
  .backbar {
    position: sticky;
    top: 0;
    z-index: 11;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px;
    background: var(--vscode-sideBar-background);
    border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
  }
  .back-btn {
    padding: 3px 6px;
    border-radius: 3px;
    font-weight: 600;
  }
  .back-btn:hover {
    background: var(--vscode-toolbar-hoverBackground);
  }
  .notice {
    padding: 8px 12px;
    font-size: 12px;
    color: var(--vscode-editorWarning-foreground, #cca700);
    border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
  }
  .onboarding {
    padding: 18px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .onboarding h3 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }
  .onboarding p {
    margin: 0;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  .btn-primary, .btn-secondary {
    width: 100%;
    padding: 6px 10px;
    border-radius: 3px;
    text-align: center;
  }
  .btn-primary {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }
  .btn-primary:hover {
    background: var(--vscode-button-hoverBackground);
  }
  .btn-secondary {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  .btn-secondary:hover {
    background: var(--vscode-button-secondaryHoverBackground);
  }
  .chain {
    border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
    padding: 10px 12px;
  }
  .chain:hover {
    background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.06));
  }
  .post {
    position: relative;
  }
  .post + .post {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px dashed rgba(128,128,128,0.18);
  }
  .post.target-post {
    background: var(--vscode-editor-selectionBackground, rgba(128,128,128,0.12));
    margin: -10px -12px;
    padding: 10px 12px;
  }
  .repost-label {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 4px;
  }
  .header {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 4px;
  }
  .avatar {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    object-fit: cover;
    background: rgba(128,128,128,0.2);
    flex-shrink: 0;
  }
  body.manual-media .avatar {
    display: none;
  }
  .author {
    font-weight: 600;
    font-size: 12.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .handle {
    color: var(--vscode-descriptionForeground);
    font-size: 11.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button.author, button.handle {
    padding: 0;
    text-align: left;
  }
  button.author:hover, button.handle:hover {
    text-decoration: underline;
  }
  .spacer {
    flex: 1;
  }
  .time {
    color: var(--vscode-descriptionForeground);
    font-size: 11px;
    flex-shrink: 0;
  }
  .ext-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--vscode-descriptionForeground);
    font-size: 12px;
    min-width: 20px;
    height: 20px;
    padding: 0 3px;
    border-radius: 3px;
  }
  .ext-link:hover {
    color: var(--vscode-textLink-foreground);
    background: var(--vscode-toolbar-hoverBackground);
  }
  .ext-link.active-tr {
    color: var(--vscode-textLink-foreground);
  }
  .ext-link.is-translating {
    cursor: wait;
    color: var(--vscode-textLink-foreground);
  }
  .ext-link .tr-spinner {
    display: none;
    width: 12px;
    height: 12px;
    border: 1.6px solid rgba(128, 128, 128, 0.3);
    border-top-color: var(--vscode-textLink-foreground);
    border-radius: 50%;
    animation: vsx-spin 0.65s linear infinite;
  }
  .ext-link.is-translating .tr-svg {
    display: none;
  }
  .ext-link.is-translating .tr-spinner {
    display: inline-block;
  }
  @keyframes vsx-spin {
    to { transform: rotate(360deg); }
  }
  .text {
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 12.5px;
    cursor: text;
    user-select: text;
    -webkit-user-select: text;
  }
  .trans-box {
    margin-top: 6px;
    padding: 5px 8px;
    border-left: 2px solid var(--vscode-textLink-foreground);
    background: var(--vscode-textBlockQuote-background, rgba(128,128,128,0.1));
    border-radius: 0 3px 3px 0;
    font-size: 12px;
  }
  .trans-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10.5px;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 2px;
  }
  .trans-body {
    white-space: pre-wrap;
    word-break: break-word;
    cursor: text;
    user-select: text;
    -webkit-user-select: text;
  }
  .trans-error {
    color: var(--vscode-errorForeground);
    font-size: 11.5px;
  }
  .head-actions {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .media-box {
    margin-top: 6px;
  }
  .media-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .media-chip {
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 3px;
    color: var(--vscode-textLink-foreground);
    background: var(--vscode-textBlockQuote-background, rgba(128,128,128,0.12));
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
  }
  .media-chip:hover {
    background: var(--vscode-toolbar-hoverBackground);
  }
  .media-chip:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .media-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 5px;
  }
  .media-slot {
    position: relative;
    max-width: 100%;
  }
  .media-thumb {
    max-height: 210px;
    max-width: 100%;
    border-radius: 4px;
    display: block;
    background: rgba(128,128,128,0.14);
    object-fit: contain;
  }
  .media-video {
    max-height: 240px;
    max-width: 100%;
    border-radius: 4px;
    display: block;
    background: #000;
  }
  .overlay-actions {
    position: absolute;
    top: 4px;
    right: 4px;
    display: flex;
    gap: 4px;
  }
  .overlay-btn {
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 3px;
    background: rgba(0, 0, 0, 0.72);
    color: #fff;
  }
  .overlay-btn:hover {
    background: rgba(0, 0, 0, 0.9);
  }
  .play-overlay-btn {
    position: absolute;
    left: 5px;
    bottom: 5px;
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 3px;
    background: rgba(0, 0, 0, 0.78);
    color: #fff;
  }
  .play-overlay-btn:hover {
    background: rgba(0, 0, 0, 0.92);
  }
  .quoted {
    margin-top: 6px;
    padding: 6px 8px;
    border-left: 2px solid var(--vscode-textBlockQuote-border, rgba(128,128,128,0.45));
    background: var(--vscode-textBlockQuote-background, rgba(128,128,128,0.08));
    border-radius: 0 3px 3px 0;
    font-size: 12px;
  }
  .quoted-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 2px;
  }
  .quoted-link {
    cursor: pointer;
  }
  .quoted-link:hover {
    color: var(--vscode-textLink-foreground);
    text-decoration: underline;
  }
  .quoted-body {
    white-space: pre-wrap;
    word-break: break-word;
    cursor: text;
    user-select: text;
    -webkit-user-select: text;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    margin-top: 6px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    cursor: default;
  }
  .meta.clickable {
    cursor: pointer;
    padding: 3px 6px;
    margin: 4px -6px -2px;
    border-radius: 3px;
  }
  .meta.clickable:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-toolbar-hoverBackground);
  }
  .section-label {
    padding: 6px 12px;
    font-size: 11px;
    font-weight: 600;
    color: var(--vscode-descriptionForeground);
    background: rgba(128,128,128,0.06);
    border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
  }
  .status-box {
    padding: 14px 12px;
    text-align: center;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  .error-box {
    padding: 12px;
    font-size: 12px;
    color: var(--vscode-errorForeground);
  }
  .load-more-wrap {
    padding: 10px 12px 20px;
  }
  .hidden {
    display: none !important;
  }
</style>
</head>
<body class="manual-media">
  <div id="feedScreen">
    <div class="topbar">
      <div class="tabs">
        <button id="tabForYou" class="tab active" data-variant="for_you">為你推薦</button>
        <button id="tabFollowing" class="tab" data-variant="following">正在跟隨</button>
      </div>
      <div class="top-actions">
        <button id="modelBtn" class="pill" title="點擊切換本地 Claude CLI 翻譯模型 (haiku / sonnet / opus)">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>
          <span id="modelLabel">haiku</span>
        </button>
        <button id="autoMediaBtn" class="pill" title="預設關閉以節省記憶體與流量；點擊推文上的媒體按鈕才會單獨載入">自動載圖: 關</button>
      </div>
    </div>
    <div id="loginWarning" class="notice hidden">目前 Cookie 缺少 auth_token 或 ct0，請重新匯入完整的 x.com Cookie。</div>
    <div id="onboarding" class="onboarding hidden"></div>
    <div id="feedList"></div>
    <div id="feedStatus" class="status-box hidden"></div>
    <div id="loadMoreWrap" class="load-more-wrap hidden">
      <button id="loadMoreBtn" class="btn-secondary">載入更多推文</button>
    </div>
  </div>

  <div id="detailScreen" class="hidden">
    <div class="backbar">
      <button id="backBtn" class="back-btn">← 返回</button>
      <button id="detailExtBtn" class="ext-link" title="在瀏覽器開啟">↗ 原推文</button>
    </div>
    <div id="detailContent"></div>
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();

  let state = {
    hasCookies: false,
    autoLoadMedia: false,
    variant: 'for_you',
    claudeModel: 'haiku',
    detectedCookieName: null,
  };
  let savedScrollY = 0;
  let view = null; // post or profile shown in detailScreen
  const viewStack = []; // views behind it, kept as live DOM so going back needs no refetch
  let reqCounter = 0;
  const pendingImages = new Map();
  const resolvedImages = new Map();
  const pendingTranslations = new Map();

  const feedScreen = document.getElementById('feedScreen');
  const detailScreen = document.getElementById('detailScreen');
  const feedList = document.getElementById('feedList');
  const feedStatus = document.getElementById('feedStatus');
  const onboarding = document.getElementById('onboarding');
  const loginWarning = document.getElementById('loginWarning');
  const loadMoreWrap = document.getElementById('loadMoreWrap');
  const loadMoreBtn = document.getElementById('loadMoreBtn');
  const detailContent = document.getElementById('detailContent');
  const detailExtBtn = document.getElementById('detailExtBtn');
  const modelBtn = document.getElementById('modelBtn');
  const modelLabel = document.getElementById('modelLabel');
  const autoMediaBtn = document.getElementById('autoMediaBtn');
  const TR_BTN_INNER =
    '<svg class="tr-svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>' +
    '<span class="tr-spinner"></span>';
  const tabForYou = document.getElementById('tabForYou');
  const tabFollowing = document.getElementById('tabFollowing');

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTime(unixSec) {
    if (!unixSec) return '';
    const diff = Math.max(1, Math.floor(Date.now() / 1000) - unixSec);
    if (diff < 60) return diff + 's';
    if (diff < 3600) return Math.floor(diff / 60) + 'm';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h';
    if (diff < 86400 * 30) return Math.floor(diff / 86400) + 'd';
    const d = new Date(unixSec * 1000);
    return (d.getMonth() + 1) + '/' + d.getDate();
  }

  function fmtNum(n) {
    if (!n) return '0';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\\.0$/, '') + '萬';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\\.0$/, '') + 'k';
    return String(n);
  }

  const imgObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const img = entry.target;
      imgObserver.unobserve(img);
      requestImageForImgEl(img);
    }
  }, { rootMargin: '120px' });

  function requestImageForImgEl(imgEl) {
    const url = imgEl.dataset.src;
    if (!url) return;
    if (resolvedImages.has(url)) {
      imgEl.src = resolvedImages.get(url);
      return;
    }
    const reqId = 'img_' + (++reqCounter);
    pendingImages.set(reqId, { kind: 'imgEl', el: imgEl, url });
    vscode.postMessage({ type: 'loadImage', reqId, url });
  }

  function observeAutoImages(container) {
    if (!state.autoLoadMedia) return;
    container.querySelectorAll('img[data-src]').forEach(img => {
      if (!img.getAttribute('src')) imgObserver.observe(img);
    });
  }

  function destroyVideosIn(container) {
    container.querySelectorAll('video').forEach(v => {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch {}
    });
  }

  function renderOnboarding() {
    if (state.hasCookies) {
      onboarding.classList.add('hidden');
      return;
    }
    feedList.innerHTML = '';
    loadMoreWrap.classList.add('hidden');
    feedStatus.classList.add('hidden');
    onboarding.classList.remove('hidden');

    const detectedBtn = state.detectedCookieName
      ? '<button class="btn-primary" data-import="detected">一鍵匯入偵測到的 ' + esc(state.detectedCookieName) + '</button>'
      : '';

    onboarding.innerHTML =
      '<h3>設定 X (Twitter) Cookie</h3>' +
      '<p>支援 Netscape cookies.txt、Cookie-Editor JSON 陣列或純字串（需含 auth_token 與 ct0），將加密存入 VS Code SecretStorage。</p>' +
      detectedBtn +
      '<button class="' + (detectedBtn ? 'btn-secondary' : 'btn-primary') + '" data-import="file">選擇 Cookie 檔案 (.txt / .json)</button>' +
      '<button class="btn-secondary" data-import="clipboard">從剪貼簿直接匯入</button>';
  }

  function renderMediaHtml(mediaList) {
    if (!Array.isArray(mediaList) || mediaList.length === 0) return '';

    if (!state.autoLoadMedia) {
      const chips = [];
      mediaList.forEach((m, idx) => {
        const num = mediaList.length > 1 ? ' ' + (idx + 1) : '';
        if (m.type === 'video') {
          if (m.previewUrl) {
            chips.push(
              '<button class="media-chip" data-load-thumb="' + esc(m.previewUrl) + '" data-video-url="' + esc(m.videoUrl || '') + '" data-label="🎬 載入縮圖' + num + '">🎬 載入縮圖' + num + '</button>'
            );
          }
          if (m.videoUrl) {
            chips.push(
              '<button class="media-chip" data-load-video="' + esc(m.videoUrl) + '" data-label="▶ 播放影片' + num + '">▶ 播放影片' + num + '</button>'
            );
          }
        } else if (m.previewUrl) {
          chips.push(
            '<button class="media-chip" data-load-thumb="' + esc(m.previewUrl) + '" data-label="🖼 載入圖片' + num + '">🖼 載入圖片' + num + '</button>'
          );
        }
      });

      const thumbCount = mediaList.filter(m => m.previewUrl).length;
      if (thumbCount > 1) {
        chips.push('<button class="media-chip" data-load-all="1">展開全部縮圖 (' + thumbCount + ')</button>');
      }

      return (
        '<div class="media-box">' +
          '<div class="media-chips">' + chips.join('') + '</div>' +
          '<div class="media-grid hidden"></div>' +
        '</div>'
      );
    }

    const slots = mediaList.map((m, idx) => {
      const num = mediaList.length > 1 ? ' ' + (idx + 1) : '';
      if (!m.previewUrl && m.videoUrl) {
        return (
          '<div class="media-slot">' +
            '<button class="media-chip" data-load-video="' + esc(m.videoUrl) + '" data-label="▶ 播放影片' + num + '">▶ 播放影片' + num + '</button>' +
          '</div>'
        );
      }
      const playBtn = m.videoUrl
        ? '<button class="play-overlay-btn" data-replace-with-video="' + esc(m.videoUrl) + '">▶ 點擊播放影片</button>'
        : '';
      return (
        '<div class="media-slot">' +
          '<img class="media-thumb" data-src="' + esc(m.previewUrl) + '" alt="" />' +
          playBtn +
        '</div>'
      );
    }).join('');

    return '<div class="media-box"><div class="media-grid">' + slots + '</div></div>';
  }

  function renderQuotedHtml(q) {
    if (!q) return '';
    const openAttrs = q.id ? ' class="quoted-link" data-open-id="' + esc(q.id) + '" data-open-url="' + esc(q.url) + '" title="點擊展開此引用推文"' : '';
    const actions = q.text
      ? '<span class="head-actions">' +
          '<button class="ext-link" data-translate-quoted="1" title="使用本地 Claude CLI 翻譯引用內文">' + TR_BTN_INNER + '</button>' +
          '<button class="ext-link" data-copy-quoted="1" title="複製引用內文">⧉</button>' +
        '</span>'
      : '';
    return (
      '<div class="quoted">' +
        '<div class="quoted-head"><span' + openAttrs + '>' + esc(q.fullName) + ' @' + esc(q.username) + '</span>' + actions + '</div>' +
        (q.text ? '<div class="quoted-body">' + esc(q.text) + '</div>' : '') +
        renderMediaHtml(q.media) +
      '</div>'
    );
  }

  function renderPostHtml(post, isTarget) {
    const verified = post.isVerified ? ' ✓' : '';
    const repost = post.isPinned
      ? '<div class="repost-label">📌 已釘選</div>'
      : post.repostedBy
      ? '<div class="repost-label">↻ ' + esc(post.repostedBy) + ' 轉發</div>'
      : '';
    const profileAttrs = ' data-profile="' + esc(post.username) + '" title="查看 @' + esc(post.username) + ' 的個人頁"';
    const avatar = state.autoLoadMedia && post.avatarUrl
      ? '<img class="avatar" data-src="' + esc(post.avatarUrl) + '" alt="" />'
      : '';
    const textBtns = post.text
      ? '<button class="ext-link" data-translate-post="1" title="使用本地 Claude CLI 翻譯">' + TR_BTN_INNER + '</button>' +
        '<button class="ext-link" data-copy-post="1" title="複製內文">⧉</button>'
      : '';
    const metaAttrs = isTarget
      ? ' class="meta"'
      : ' class="meta clickable" data-open-id="' + esc(post.id) + '" data-open-url="' + esc(post.url) + '" title="點擊展開回覆串"';

    return (
      '<div class="post' + (isTarget ? ' target-post' : '') + '">' +
        repost +
        '<div class="header">' +
          avatar +
          '<button class="author"' + profileAttrs + '>' + esc(post.fullName) + verified + '</button>' +
          '<button class="handle"' + profileAttrs + '>@' + esc(post.username) + '</button>' +
          '<span class="spacer"></span>' +
          '<span class="time">' + esc(fmtTime(post.takenAt)) + '</span>' +
          textBtns +
          '<button class="ext-link" data-copy-url="' + esc(post.url) + '" title="複製推文連結">🔗</button>' +
          '<button class="ext-link" data-ext-url="' + esc(post.url) + '" title="在瀏覽器開啟">↗</button>' +
        '</div>' +
        (post.text ? '<div class="text">' + esc(post.text) + '</div>' : '') +
        renderMediaHtml(post.media) +
        renderQuotedHtml(post.quotedPost) +
        '<div' + metaAttrs + '>' +
          '<span>💬 ' + fmtNum(post.replyCount) + '</span>' +
          '<span>↻ ' + fmtNum(post.repostCount) + '</span>' +
          '<span>♥ ' + fmtNum(post.likeCount) + '</span>' +
          (post.viewCount ? '<span>👁 ' + fmtNum(post.viewCount) + '</span>' : '') +
        '</div>' +
      '</div>'
    );
  }

  function renderChainEl(chain) {
    const div = document.createElement('div');
    div.className = 'chain';
    div.innerHTML = chain.posts.map(p => renderPostHtml(p, false)).join('');
    return div;
  }

  function renderProfileHtml(p) {
    const avatar = state.autoLoadMedia && p.avatarUrl
      ? '<img class="avatar" data-src="' + esc(p.avatarUrl) + '" alt="" />'
      : '';
    return (
      '<div class="chain">' +
        '<div class="header">' +
          avatar +
          '<span class="author">' + esc(p.fullName) + (p.isVerified ? ' ✓' : '') + '</span>' +
          '<span class="handle">@' + esc(p.username) + '</span>' +
        '</div>' +
        (p.bio ? '<div class="text">' + esc(p.bio) + '</div>' : '') +
        '<div class="meta">' +
          '<span>' + fmtNum(p.postCount) + ' 則推文</span>' +
          '<span>' + fmtNum(p.followingCount) + ' 正在跟隨</span>' +
          '<span>' + fmtNum(p.followerCount) + ' 跟隨者</span>' +
        '</div>' +
      '</div>'
    );
  }

  function showView(v, scrollY) {
    view = v;
    detailContent.replaceChildren(v.el);
    detailExtBtn.textContent = v.username ? '↗ 個人頁' : '↗ 原推文';
    window.scrollTo(0, scrollY);
  }

  function openView(props, request, loadingText) {
    if (detailScreen.classList.contains('hidden')) {
      savedScrollY = window.scrollY;
      feedScreen.classList.add('hidden');
      detailScreen.classList.remove('hidden');
    } else if (view) {
      view.scrollY = window.scrollY;
      viewStack.push(view);
    }
    const el = document.createElement('div');
    el.innerHTML = '<div class="status-box">' + esc(loadingText) + '</div>';
    showView({ ...props, id: ++reqCounter, el }, 0);
    vscode.postMessage({ ...request, viewId: view.id });
  }

  function closeDetailScreen() {
    destroyVideosIn(detailContent);
    detailContent.replaceChildren();
    view = null;
    viewStack.length = 0;
    detailScreen.classList.add('hidden');
    feedScreen.classList.remove('hidden');
  }

  function findView(viewId) {
    return [view, ...viewStack].find(v => v && v.id === viewId);
  }

  function loadMoreProfile(v) {
    if (v.loadingMore) return;
    v.loadingMore = true;
    v.moreFailed = false;
    v.el.querySelector('[data-profile-more]').textContent = '載入中...';
    vscode.postMessage({ type: 'loadMoreProfile', username: v.username, cursor: v.cursor, viewId: v.id });
  }

  function appendProfilePosts(v, msg) {
    const oldBtn = v.el.querySelector('[data-profile-more]');
    if (oldBtn) oldBtn.parentElement.remove();
    for (const c of msg.chains) {
      const el = renderChainEl(c);
      v.el.appendChild(el);
      observeAutoImages(el);
    }
    v.loadingMore = false;
    v.cursor = msg.cursor;
    if (v.cursor) {
      v.el.insertAdjacentHTML(
        'beforeend',
        '<div class="load-more-wrap"><button class="btn-secondary" data-profile-more="1">載入更多推文</button></div>'
      );
    }
  }

  function updateUIState() {
    document.body.classList.toggle('manual-media', !state.autoLoadMedia);
    autoMediaBtn.classList.toggle('on', Boolean(state.autoLoadMedia));
    autoMediaBtn.textContent = state.autoLoadMedia ? '自動載圖: 開' : '自動載圖: 關';
    modelLabel.textContent = state.claudeModel || 'haiku';
    tabForYou.classList.toggle('active', state.variant === 'for_you');
    tabFollowing.classList.toggle('active', state.variant === 'following');
    renderOnboarding();
  }

  function triggerTranslation(btnEl, sourceTextEl) {
    if (!sourceTextEl || !sourceTextEl.textContent) return;
    const existing = sourceTextEl.nextElementSibling;
    const currentModel = state.claudeModel || 'haiku';
    if (existing && existing.classList.contains('trans-box') && !existing.dataset.hasError) {
      if (existing.dataset.model === currentModel) {
        const nowHidden = existing.classList.toggle('hidden');
        btnEl.classList.toggle('active-tr', !nowHidden);
        return;
      }
      existing.remove();
    } else if (existing && existing.classList.contains('trans-box')) {
      existing.remove();
    }

    btnEl.disabled = true;
    btnEl.classList.remove('active-tr');
    btnEl.classList.add('is-translating');
    const reqId = 'tr_' + (++reqCounter);
    pendingTranslations.set(reqId, { btnEl, sourceTextEl });
    vscode.postMessage({ type: 'translateText', reqId, text: sourceTextEl.textContent });
  }

  function mountThumbIntoGrid(chipBtn, url, videoUrl) {
    const box = chipBtn.closest('.media-box');
    const grid = box && box.querySelector('.media-grid');
    if (!grid || !url) return;

    const origLabel = chipBtn.getAttribute('data-label') || '🖼 載入圖片';

    const finishMount = dataUrl => {
      grid.classList.remove('hidden');
      chipBtn.classList.add('hidden');
      chipBtn.disabled = false;
      chipBtn.textContent = origLabel;

      const slot = document.createElement('div');
      slot.className = 'media-slot';

      const img = document.createElement('img');
      img.className = 'media-thumb';
      img.src = dataUrl;
      slot.appendChild(img);

      const actions = document.createElement('div');
      actions.className = 'overlay-actions';
      const closeBtn = document.createElement('button');
      closeBtn.className = 'overlay-btn';
      closeBtn.textContent = '✕ 收合';
      closeBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        destroyVideosIn(slot);
        slot.remove();
        chipBtn.classList.remove('hidden');
        if (grid.children.length === 0) grid.classList.add('hidden');
      });
      actions.appendChild(closeBtn);
      slot.appendChild(actions);

      if (videoUrl) {
        const playBtn = document.createElement('button');
        playBtn.className = 'play-overlay-btn';
        playBtn.textContent = '▶ 播放影片';
        playBtn.setAttribute('data-replace-with-video', videoUrl);
        slot.appendChild(playBtn);
      }

      grid.appendChild(slot);
    };

    if (resolvedImages.has(url)) {
      finishMount(resolvedImages.get(url));
      return;
    }

    chipBtn.disabled = true;
    chipBtn.textContent = '載入中...';
    const reqId = 'img_' + (++reqCounter);
    pendingImages.set(reqId, {
      kind: 'chip',
      url,
      onLoad: finishMount,
      onError: () => {
        chipBtn.disabled = false;
        chipBtn.textContent = origLabel + ' (重試)';
      },
    });
    vscode.postMessage({ type: 'loadImage', reqId, url });
  }

  function mountVideoIntoGrid(chipBtn, videoUrl) {
    const box = chipBtn.closest('.media-box');
    const grid = box && box.querySelector('.media-grid');
    if (!grid || !videoUrl) return;

    grid.classList.remove('hidden');
    chipBtn.classList.add('hidden');

    const slot = document.createElement('div');
    slot.className = 'media-slot';

    const video = document.createElement('video');
    video.className = 'media-video';
    video.controls = true;
    video.playsInline = true;
    video.autoplay = true;
    video.src = videoUrl;
    slot.appendChild(video);

    const actions = document.createElement('div');
    actions.className = 'overlay-actions';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'overlay-btn';
    closeBtn.textContent = '✕ 關閉影片';
    closeBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      destroyVideosIn(slot);
      slot.remove();
      chipBtn.classList.remove('hidden');
      if (grid.children.length === 0) grid.classList.add('hidden');
    });
    actions.appendChild(closeBtn);
    slot.appendChild(actions);

    grid.appendChild(slot);
  }

  tabForYou.addEventListener('click', () => {
    if (state.variant !== 'for_you') {
      vscode.postMessage({ type: 'switchVariant', variant: 'for_you' });
    }
  });

  tabFollowing.addEventListener('click', () => {
    if (state.variant !== 'following') {
      vscode.postMessage({ type: 'switchVariant', variant: 'following' });
    }
  });

  modelBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'selectModel' });
  });

  autoMediaBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'toggleStealth' });
  });

  loadMoreBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'loadMore' });
  });

  document.getElementById('backBtn').addEventListener('click', () => {
    const prev = viewStack.pop();
    if (prev) {
      destroyVideosIn(detailContent);
      showView(prev, prev.scrollY);
      return;
    }
    closeDetailScreen();
    window.scrollTo(0, savedScrollY);
  });

  detailExtBtn.addEventListener('click', () => {
    if (view) {
      vscode.postMessage({ type: 'openExternal', url: view.url });
    }
  });

  let loadingMore = false;
  window.addEventListener('scroll', () => {
    const nearBottom = window.innerHeight + window.scrollY >= document.body.offsetHeight - 750;
    if (view) {
      // after a failure only the button retries, so scrolling cannot hammer X
      if (nearBottom && view.cursor && !view.moreFailed) loadMoreProfile(view);
      return;
    }
    if (loadingMore || loadMoreWrap.classList.contains('hidden')) return;
    if (nearBottom) {
      loadingMore = true;
      loadMoreBtn.textContent = '載入中...';
      vscode.postMessage({ type: 'loadMore' });
    }
  }, { passive: true });

  document.body.addEventListener('click', e => {
    const target = e.target;
    if (!(target instanceof Element)) return;

    const importBtn = target.closest('[data-import]');
    if (importBtn) {
      vscode.postMessage({ type: 'importCookie', mode: importBtn.getAttribute('data-import') });
      return;
    }

    const extBtn = target.closest('[data-ext-url]');
    if (extBtn) {
      e.stopPropagation();
      vscode.postMessage({ type: 'openExternal', url: extBtn.getAttribute('data-ext-url') });
      return;
    }

    const copyUrlBtn = target.closest('[data-copy-url]');
    if (copyUrlBtn instanceof HTMLElement) {
      e.stopPropagation();
      vscode.postMessage({ type: 'copyText', text: copyUrlBtn.getAttribute('data-copy-url') });
      copyUrlBtn.textContent = '✓';
      setTimeout(() => { copyUrlBtn.textContent = '🔗'; }, 1200);
      return;
    }

    const transPostBtn = target.closest('[data-translate-post]');
    if (transPostBtn instanceof HTMLButtonElement) {
      e.stopPropagation();
      const postEl = transPostBtn.closest('.post');
      const textEl = postEl && postEl.querySelector(':scope > .text');
      triggerTranslation(transPostBtn, textEl);
      return;
    }

    const transQuotedBtn = target.closest('[data-translate-quoted]');
    if (transQuotedBtn instanceof HTMLButtonElement) {
      e.stopPropagation();
      const qEl = transQuotedBtn.closest('.quoted');
      const bodyEl = qEl && qEl.querySelector('.quoted-body');
      triggerTranslation(transQuotedBtn, bodyEl);
      return;
    }

    const copyTransBtn = target.closest('[data-copy-trans]');
    if (copyTransBtn instanceof HTMLElement) {
      e.stopPropagation();
      const box = copyTransBtn.closest('.trans-box');
      const body = box && box.querySelector('.trans-body');
      if (body && body.textContent) {
        vscode.postMessage({ type: 'copyText', text: body.textContent });
        copyTransBtn.textContent = '✓';
        setTimeout(() => { copyTransBtn.textContent = '⧉'; }, 1200);
      }
      return;
    }

    const closeTransBtn = target.closest('[data-close-trans]');
    if (closeTransBtn instanceof HTMLElement) {
      e.stopPropagation();
      const box = closeTransBtn.closest('.trans-box');
      if (box) {
        box.classList.add('hidden');
        const wrap = box.closest('.quoted') || box.closest('.post');
        const trBtn = wrap && wrap.querySelector('[data-translate-quoted], [data-translate-post]');
        if (trBtn) trBtn.classList.remove('active-tr');
      }
      return;
    }

    const copyPostBtn = target.closest('[data-copy-post]');
    if (copyPostBtn instanceof HTMLElement) {
      e.stopPropagation();
      const postEl = copyPostBtn.closest('.post');
      const textEl = postEl && postEl.querySelector(':scope > .text');
      if (textEl && textEl.textContent) {
        vscode.postMessage({ type: 'copyText', text: textEl.textContent });
        copyPostBtn.textContent = '✓';
        setTimeout(() => { copyPostBtn.textContent = '⧉'; }, 1200);
      }
      return;
    }

    const copyQuotedBtn = target.closest('[data-copy-quoted]');
    if (copyQuotedBtn instanceof HTMLElement) {
      e.stopPropagation();
      const qEl = copyQuotedBtn.closest('.quoted');
      const bodyEl = qEl && qEl.querySelector('.quoted-body');
      if (bodyEl && bodyEl.textContent) {
        vscode.postMessage({ type: 'copyText', text: bodyEl.textContent });
        copyQuotedBtn.textContent = '✓';
        setTimeout(() => { copyQuotedBtn.textContent = '⧉'; }, 1200);
      }
      return;
    }

    const thumbChip = target.closest('[data-load-thumb]');
    if (thumbChip instanceof HTMLButtonElement) {
      e.stopPropagation();
      mountThumbIntoGrid(
        thumbChip,
        thumbChip.getAttribute('data-load-thumb'),
        thumbChip.getAttribute('data-video-url')
      );
      return;
    }

    const videoChip = target.closest('[data-load-video]');
    if (videoChip instanceof HTMLButtonElement) {
      e.stopPropagation();
      mountVideoIntoGrid(videoChip, videoChip.getAttribute('data-load-video'));
      return;
    }

    const replaceVideoBtn = target.closest('[data-replace-with-video]');
    if (replaceVideoBtn instanceof HTMLElement) {
      e.stopPropagation();
      const vUrl = replaceVideoBtn.getAttribute('data-replace-with-video');
      const slot = replaceVideoBtn.closest('.media-slot');
      if (slot && vUrl) {
        const img = slot.querySelector('img');
        if (img) img.remove();
        replaceVideoBtn.remove();
        const video = document.createElement('video');
        video.className = 'media-video';
        video.controls = true;
        video.playsInline = true;
        video.autoplay = true;
        video.src = vUrl;
        slot.insertBefore(video, slot.firstChild);
      }
      return;
    }

    const loadAllBtn = target.closest('[data-load-all]');
    if (loadAllBtn instanceof HTMLButtonElement) {
      e.stopPropagation();
      const chipsWrap = loadAllBtn.parentElement;
      if (chipsWrap) {
        chipsWrap.querySelectorAll('button[data-load-thumb]:not(.hidden)').forEach(btn => {
          if (btn instanceof HTMLButtonElement && !btn.disabled) {
            mountThumbIntoGrid(
              btn,
              btn.getAttribute('data-load-thumb'),
              btn.getAttribute('data-video-url')
            );
          }
        });
        loadAllBtn.remove();
      }
      return;
    }

    const profileBtn = target.closest('[data-profile]');
    if (profileBtn) {
      const username = profileBtn.getAttribute('data-profile');
      // already on this person's page
      if (view && view.username && view.username.toLowerCase() === username.toLowerCase()) return;
      openView(
        { username, url: 'https://x.com/' + username },
        { type: 'openProfile', username },
        '正在讀取 @' + username + ' 的個人頁...'
      );
      return;
    }

    if (target.closest('[data-profile-more]')) {
      loadMoreProfile(view);
      return;
    }

    const openEl = target.closest('[data-open-id]');
    if (openEl) {
      const id = openEl.getAttribute('data-open-id');
      const url = openEl.getAttribute('data-open-url');
      if (id) {
        openView({ url: url || 'https://x.com/i/status/' + id }, { type: 'openPost', id }, '正在展開推文與回覆...');
      }
    }
  });

  let cachedFeedChains = [];

  function rerenderCachedFeed() {
    if (!state.hasCookies || cachedFeedChains.length === 0) return;
    destroyVideosIn(feedList);
    feedList.innerHTML = '';
    for (const c of cachedFeedChains) {
      feedList.appendChild(renderChainEl(c));
    }
    observeAutoImages(feedList);
  }

  window.addEventListener('message', event => {
    const msg = event.data;
    if (!msg) return;

    switch (msg.type) {
      case 'state': {
        const modeChanged = state.autoLoadMedia !== msg.autoLoadMedia;
        state = { ...state, ...msg };
        updateUIState();
        if (modeChanged) {
          rerenderCachedFeed();
        }
        break;
      }
      case 'loading': {
        if (msg.target === 'feed') {
          closeDetailScreen();
          window.scrollTo(0, 0);
          onboarding.classList.add('hidden');
          destroyVideosIn(feedList);
          feedList.innerHTML = '';
          loadMoreWrap.classList.add('hidden');
          feedStatus.className = 'status-box';
          feedStatus.textContent = '正在讀取 X 時間軸...';
        } else if (msg.target === 'more') {
          loadingMore = true;
          loadMoreBtn.textContent = '載入中...';
        }
        break;
      }
      case 'feedData': {
        loadingMore = false;
        state.variant = msg.variant;
        updateUIState();
        loginWarning.classList.toggle('hidden', Boolean(msg.isLoggedIn));
        cachedFeedChains = msg.chains || [];
        destroyVideosIn(feedList);
        feedList.innerHTML = '';
        if (cachedFeedChains.length === 0) {
          feedStatus.className = 'status-box';
          feedStatus.textContent = '目前沒有可顯示的推文，請確認 Cookie 是否有效。';
        } else {
          feedStatus.classList.add('hidden');
          for (const c of cachedFeedChains) {
            feedList.appendChild(renderChainEl(c));
          }
          observeAutoImages(feedList);
        }
        loadMoreBtn.textContent = '載入更多推文';
        loadMoreWrap.classList.toggle('hidden', !msg.hasNextPage);
        break;
      }
      case 'moreFeedData': {
        loadingMore = false;
        const moreChains = msg.chains || [];
        cachedFeedChains = cachedFeedChains.concat(moreChains);
        for (const c of moreChains) {
          const el = renderChainEl(c);
          feedList.appendChild(el);
          observeAutoImages(el);
        }
        loadMoreBtn.textContent = '載入更多推文';
        loadMoreWrap.classList.toggle('hidden', !msg.hasNextPage);
        break;
      }
      case 'postDetailData': {
        const v = findView(msg.viewId);
        if (!v) break;
        const d = msg.detail || {};
        let html = '';
        if (Array.isArray(d.parents) && d.parents.length > 0) {
          html += '<div class="chain">' + d.parents.map(p => renderPostHtml(p, false)).join('') + '</div>';
        }
        if (d.target) {
          v.url = d.target.url;
          html += '<div class="chain">' + renderPostHtml(d.target, true) + '</div>';
        }
        if (Array.isArray(d.replies) && d.replies.length > 0) {
          html += '<div class="section-label">回覆 (' + d.replies.length + ')</div>';
          for (const rc of d.replies) {
            html += '<div class="chain">' + rc.posts.map(p => renderPostHtml(p, false)).join('') + '</div>';
          }
        } else {
          html += '<div class="status-box">尚無顯示的回覆，可點右上角「↗ 原推文」在瀏覽器檢視。</div>';
        }
        v.el.innerHTML = html;
        observeAutoImages(v.el);
        break;
      }
      case 'profileData': {
        const v = findView(msg.viewId);
        if (!v) break;
        v.el.innerHTML =
          renderProfileHtml(msg.profile) +
          (msg.chains.length === 0
            ? '<div class="status-box">' + (msg.profile.isProtected ? '這個帳號的推文受到保護，只有獲准的跟隨者可以查看。' : '目前沒有可顯示的推文。') + '</div>'
            : '');
        observeAutoImages(v.el);
        appendProfilePosts(v, msg);
        break;
      }
      case 'moreProfileData': {
        const v = findView(msg.viewId);
        if (v) appendProfilePosts(v, msg);
        break;
      }
      case 'error': {
        if (msg.target === 'detail' || msg.target === 'moreProfile') {
          const v = findView(msg.viewId);
          if (!v) break;
          if (msg.target === 'detail') {
            v.el.innerHTML = '<div class="error-box">' + esc(msg.message) + '</div>';
          } else {
            v.loadingMore = false;
            v.moreFailed = true;
            v.el.querySelector('[data-profile-more]').textContent = msg.message + '（點擊重試）';
          }
          break;
        }
        loadingMore = false;
        loadMoreBtn.textContent = '重試載入更多';
        feedStatus.className = 'error-box';
        feedStatus.textContent = msg.message;
        break;
      }
      case 'imageLoaded': {
        const item = pendingImages.get(msg.reqId);
        if (item) {
          pendingImages.delete(msg.reqId);
          resolvedImages.set(item.url, msg.dataUrl);
          if (item.kind === 'imgEl') {
            item.el.src = msg.dataUrl;
          } else if (item.kind === 'chip' && item.onLoad) {
            item.onLoad(msg.dataUrl);
          }
        }
        break;
      }
      case 'imageError': {
        const item = pendingImages.get(msg.reqId);
        if (item) {
          pendingImages.delete(msg.reqId);
          if (item.kind === 'chip' && item.onError) {
            item.onError();
          }
        }
        break;
      }
      case 'translationDone': {
        const pending = pendingTranslations.get(msg.reqId);
        if (pending) {
          pendingTranslations.delete(msg.reqId);
          pending.btnEl.disabled = false;
          pending.btnEl.classList.remove('is-translating');
          pending.btnEl.classList.add('active-tr');

          const prev = pending.sourceTextEl.nextElementSibling;
          if (prev && prev.classList.contains('trans-box')) prev.remove();

          const box = document.createElement('div');
          box.className = 'trans-box';
          box.dataset.model = msg.model || state.claudeModel || 'haiku';
          box.innerHTML =
            '<div class="trans-head">' +
              '<span>Claude (' + esc(box.dataset.model) + ')</span>' +
              '<span class="head-actions">' +
                '<button class="ext-link" data-copy-trans="1" title="複製譯文">⧉</button>' +
                '<button class="ext-link" data-close-trans="1" title="收合譯文">✕</button>' +
              '</span>' +
            '</div>' +
            '<div class="trans-body">' + esc(msg.translated) + '</div>';
          pending.sourceTextEl.insertAdjacentElement('afterend', box);
        }
        break;
      }
      case 'translationError': {
        const pending = pendingTranslations.get(msg.reqId);
        if (pending) {
          pendingTranslations.delete(msg.reqId);
          pending.btnEl.disabled = false;
          pending.btnEl.classList.remove('is-translating');

          const prev = pending.sourceTextEl.nextElementSibling;
          if (prev && prev.classList.contains('trans-box')) prev.remove();

          const box = document.createElement('div');
          box.className = 'trans-box';
          box.dataset.hasError = '1';
          box.innerHTML =
            '<div class="trans-head">' +
              '<span>翻譯錯誤</span>' +
              '<button class="ext-link" data-close-trans="1" title="關閉">✕</button>' +
            '</div>' +
            '<div class="trans-error">' + esc(msg.message) + '</div>';
          pending.sourceTextEl.insertAdjacentElement('afterend', box);
        }
        break;
      }
    }
  });

  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
  }
}
