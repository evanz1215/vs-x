import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { XFeedViewProvider } from './feedView';
import { ClaudeModelOption } from './translator';
import { XClient } from './xClient';

const SECRET_KEY = 'vsX.cookieRaw';

function findDetectedCookieFile(context: vscode.ExtensionContext): string | null {
  const dirs: string[] = [];
  for (const wf of vscode.workspace.workspaceFolders || []) {
    dirs.push(wf.uri.fsPath);
  }
  dirs.push(context.extensionUri.fsPath);
  dirs.push(path.join(os.homedir(), 'Downloads'));

  for (const dir of dirs) {
    try {
      const files = fs.readdirSync(dir);
      const hit = files.find(f => /(?:^|[._-])(?:x|twitter)(?:[._-]com)?[._-]*cookies?\.(txt|json)$/i.test(f));
      if (hit) {
        return path.join(dir, hit);
      }
    } catch {
      // Ignore unreadable directory
    }
  }
  return null;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const client = new XClient();

  const saved = await context.secrets.get(SECRET_KEY);
  if (saved) {
    try {
      client.setCookieInput(saved);
    } catch {
      await context.secrets.delete(SECRET_KEY);
    }
  }

  let provider: XFeedViewProvider;

  const saveAndApplyCookie = async (raw: string): Promise<void> => {
    const parsed = client.setCookieInput(raw);
    await context.secrets.store(SECRET_KEY, raw);
    const authHint = parsed.hasAuth ? '含 auth_token + ct0 (完整登入)' : '缺少 auth_token 或 ct0';
    vscode.window.showInformationMessage(`X Cookie 已加密儲存（共 ${parsed.count} 個欄位，${authHint}）`);
    await provider.refresh();
  };

  const handleImportCookie = async (mode?: 'quick' | 'clipboard' | 'file' | 'detected'): Promise<void> => {
    try {
      let chosen = mode;
      const detectedPath = findDetectedCookieFile(context);

      if (!chosen || chosen === 'quick') {
        const items: Array<vscode.QuickPickItem & { id: 'detected' | 'file' | 'clipboard' }> = [];
        if (detectedPath) {
          items.push({
            id: 'detected',
            label: `$(file-text) 直接匯入 ${path.basename(detectedPath)}`,
            description: path.dirname(detectedPath),
          });
        }
        items.push(
          {
            id: 'file',
            label: '$(folder-opened) 選擇 Cookie 檔案 (.txt / .json)',
            description: '支援 Netscape cookies.txt 與 Cookie-Editor JSON',
          },
          {
            id: 'clipboard',
            label: '$(clippy) 從剪貼簿匯入',
            description: '直接讀取剛複製的 JSON、cookies.txt 或 key=value 字串',
          }
        );
        const pick = await vscode.window.showQuickPick(items, {
          placeHolder: '選擇匯入 X Cookie 的方式（將存入 VS Code SecretStorage）',
        });
        if (!pick) return;
        chosen = pick.id;
      }

      if (chosen === 'detected' && detectedPath) {
        const raw = fs.readFileSync(detectedPath, 'utf8');
        await saveAndApplyCookie(raw);
      } else if (chosen === 'file') {
        const downloadsUri = vscode.Uri.file(path.join(os.homedir(), 'Downloads'));
        const uris = await vscode.window.showOpenDialog({
          canSelectMany: false,
          defaultUri: downloadsUri,
          openLabel: '匯入 X Cookie',
          filters: {
            'Cookie Files': ['txt', 'json'],
            'All Files': ['*'],
          },
        });
        if (!uris || uris.length === 0) return;
        const raw = fs.readFileSync(uris[0].fsPath, 'utf8');
        await saveAndApplyCookie(raw);
      } else if (chosen === 'clipboard') {
        const raw = await vscode.env.clipboard.readText();
        await saveAndApplyCookie(raw);
      }
    } catch (err: any) {
      vscode.window.showErrorMessage(`匯入 X Cookie 失敗：${err?.message || err}`);
    }
  };

  const handleSelectClaudeModel = async (): Promise<void> => {
    const cfg = vscode.workspace.getConfiguration('vsX');
    const current = cfg.get<string>('claudeModel', 'haiku');
    const options: Array<vscode.QuickPickItem & { model: ClaudeModelOption }> = [
      {
        model: 'haiku',
        label: `${current === 'haiku' ? '$(check) ' : ''}haiku`,
        description: '預設・速度最快、最省額度',
      },
      {
        model: 'sonnet',
        label: `${current === 'sonnet' ? '$(check) ' : ''}sonnet`,
        description: '進階語境理解與雙關梗翻譯',
      },
      {
        model: 'opus',
        label: `${current === 'opus' ? '$(check) ' : ''}opus`,
        description: '最高品質，速度較慢',
      },
    ];
    const picked = await vscode.window.showQuickPick(options, {
      placeHolder: '選擇本地 Claude CLI 翻譯模型',
    });
    if (!picked) return;
    await cfg.update('claudeModel', picked.model, vscode.ConfigurationTarget.Global);
    provider.syncState();
  };

  provider = new XFeedViewProvider(
    context,
    client,
    handleImportCookie,
    () => findDetectedCookieFile(context)
  );

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(XFeedViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('vsX')) {
        provider.syncState();
      }
    }),
    vscode.commands.registerCommand('vsX.refresh', () => provider.refresh()),
    vscode.commands.registerCommand('vsX.toggleStealth', () => provider.toggleStealth()),
    vscode.commands.registerCommand('vsX.selectClaudeModel', handleSelectClaudeModel),
    vscode.commands.registerCommand('vsX.importCookie', () => handleImportCookie('quick')),
    vscode.commands.registerCommand('vsX.clearCookie', async () => {
      await context.secrets.delete(SECRET_KEY);
      client.clearCookies();
      provider.syncState();
      vscode.window.showInformationMessage('已清除儲存的 X Cookie');
    })
  );
}

export function deactivate(): void {}
