export interface MediaItem {
  type: 'image' | 'video';
  previewUrl: string;
  videoUrl?: string;
  width?: number;
  height?: number;
}

export interface QuotedPost {
  id: string;
  username: string;
  fullName: string;
  text: string;
  url: string;
  media: MediaItem[];
}

export interface XPost {
  id: string;
  username: string;
  fullName: string;
  avatarUrl: string;
  isVerified: boolean;
  text: string;
  takenAt: number;
  likeCount: number;
  replyCount: number;
  repostCount: number;
  viewCount: number;
  media: MediaItem[];
  quotedPost?: QuotedPost;
  repostedBy?: string;
  isPinned?: boolean;
  url: string;
}

export interface UserProfile {
  username: string;
  fullName: string;
  avatarUrl: string;
  isVerified: boolean;
  isProtected: boolean;
  bio: string;
  postCount: number;
  followingCount: number;
  followerCount: number;
}

export interface UserPostsResult {
  chains: TweetChain[];
  cursor: string | null;
}

export interface TweetChain {
  id: string;
  posts: XPost[];
}

export interface FeedResult {
  chains: TweetChain[];
  hasNextPage: boolean;
  isLoggedIn: boolean;
}

export interface PostDetailResult {
  parents: XPost[];
  target: XPost | null;
  replies: TweetChain[];
}

export interface ParsedXCookies {
  cookieHeader: string;
  csrfToken: string;
  hasAuth: boolean;
  count: number;
}

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// Public X Web Client OAuth2 Bearer Token
const WEB_BEARER =
  'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

const FETCH_TIMEOUT_MS = 15000;

// shortcut: fallback Relay IDs verified on x-web; auto-refreshed from x-web bundles on 400/404/422
const DEFAULT_QUERY_IDS = {
  HomeTimeline: 'aZwkBSVPlVqZDyKiZpmOGQ',
  HomeLatestTimelineQuery: 'Wp7K5J7uEAuLRdeoPJ1Lmw',
  TweetDetail: 'Ujh2jA_cKq7H9BLgX9OwQA',
  UserByScreenName: 'gFItwaarqCVk6mXBeVywRA',
  UserOriginalsTimeline: 'JPHh5YxR8-2_Y5zRE0FHrQ',
};

const RELAY_PV = {
  __relay_internal__pv__liveeventpostcontextenabledrelayprovider: true,
  __relay_internal__pv__replydownvoteenabledrelayprovider: false,
  __relay_internal__pv__timelineuserbioautotranslationrelayprovider: true,
  __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true,
  __relay_internal__pv__xclientsfeaturestranslationgroktranslatedpostenabledrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestranslationnoteautotranslationenabledrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestweetcomponentsgrokanalyzepostrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestweetcomponentspostctapostctafetchenabledrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestweetsportspostcontextenabledrelayprovider: true,
};

// X answers 422 when a variable declared by the query is missing
const PROFILE_POSTS_PV = {
  ...RELAY_PV,
  __relay_internal__pv__brandpartnerlabelenabledrelayprovider: false,
  __relay_internal__pv__brandpartnerreviewenabledrelayprovider: false,
  __relay_internal__pv__brandpartnertaggingenabledrelayprovider: false,
  __relay_internal__pv__composerv2enabledrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestweetcomponentsmediavideochaptersfetchenabledrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestweetcomponentssupplementaryframeenabledrelayprovider: false,
  __relay_internal__pv__xclientsfeaturestweetliveeventpostcontextliveeventpostcontextenabledrelayprovider: false,
};

function isAllowedXCookieDomain(domain?: string): boolean {
  if (!domain) return true;
  const d = domain.toLowerCase();
  return d === 'x.com' || d.endsWith('.x.com') || d === 'twitter.com' || d.endsWith('.twitter.com');
}

export function parseXCookieInput(raw: string): ParsedXCookies {
  const text = raw.trim();
  if (!text) {
    throw new Error('Cookie 內容為空');
  }

  const map = new Map<string, string>();

  if (text.startsWith('[') || text.startsWith('{')) {
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.cookies) ? parsed.cookies : [parsed];
    for (const item of list) {
      if (item && typeof item.name === 'string' && typeof item.value === 'string') {
        if (isAllowedXCookieDomain(item.domain)) {
          map.set(item.name.trim(), item.value.trim());
        }
      }
    }
  } else if (text.includes('\t') || text.startsWith('# Netscape') || text.startsWith('# HTTP Cookie')) {
    for (const rawLine of text.split(/\r?\n/)) {
      let line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('#HttpOnly_')) {
        line = line.slice('#HttpOnly_'.length);
      } else if (line.startsWith('#')) {
        continue;
      }
      const cols = line.split('\t');
      if (cols.length >= 7 && isAllowedXCookieDomain(cols[0])) {
        const name = cols[5].trim();
        const val = cols.slice(6).join('\t').trim();
        if (name) map.set(name, val);
      }
    }
  } else {
    const cleaned = text.replace(/^cookie\s*:\s*/i, '');
    for (const part of cleaned.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) {
        const name = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        if (name) map.set(name, val);
      }
    }
  }

  if (map.size === 0) {
    throw new Error('無法辨識 Cookie 格式，請使用 Netscape cookies.txt、Cookie-Editor JSON 或 key=value 字串');
  }

  const csrfToken = map.get('ct0') || '';
  const hasAuth = Boolean(map.get('auth_token') && csrfToken);
  const cookieHeader = Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  return {
    cookieHeader,
    csrfToken,
    hasAuth,
    count: map.size,
  };
}

export function isAllowedMediaHost(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h.endsWith('.twimg.com') || h === 'twimg.com';
  } catch {
    return false;
  }
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractMediaFromTweet(t: any): MediaItem[] {
  const rawList: any[] =
    (Array.isArray(t.media_entities2) && t.media_entities2) ||
    (Array.isArray(t.legacy?.extended_entities?.media) && t.legacy.extended_entities.media) ||
    (Array.isArray(t.legacy?.entities?.media) && t.legacy.entities.media) ||
    [];

  const items: MediaItem[] = [];
  for (const m of rawList) {
    const rawImg = typeof m?.media_url_https === 'string' ? m.media_url_https : '';
    let previewUrl = '';
    if (rawImg && isAllowedMediaHost(rawImg)) {
      previewUrl = rawImg.includes('?') ? rawImg : `${rawImg}?name=medium`;
    }

    const isVideo = m?.type === 'video' || m?.type === 'animated_gif' || Boolean(m?.video_info);
    let videoUrl: string | undefined;
    if (isVideo && Array.isArray(m?.video_info?.variants)) {
      const mp4s = m.video_info.variants.filter(
        (v: any) => v?.content_type === 'video/mp4' && typeof v?.url === 'string' && isAllowedMediaHost(v.url)
      );
      if (mp4s.length > 0) {
        mp4s.sort((a: any, b: any) => (a.bitrate || 9999999) - (b.bitrate || 9999999));
        // Pick ~500-950kbps stream if available, otherwise lowest bitrate
        const chosen = mp4s.find((v: any) => (v.bitrate || 0) >= 500000) || mp4s[0];
        videoUrl = chosen.url;
      }
    }

    if (previewUrl || videoUrl) {
      items.push({
        type: isVideo ? 'video' : 'image',
        previewUrl,
        videoUrl,
        width: m?.original_info?.width,
        height: m?.original_info?.height,
      });
    }
  }
  return items;
}

function extractTweetText(t: any): string {
  let text: string =
    t.note_tweet?.note_tweet_results?.result?.text ||
    t.details?.full_text ||
    t.legacy?.full_text ||
    '';

  const urlEntities: any[] = [
    ...(Array.isArray(t.url_entities) ? t.url_entities : []),
    ...(Array.isArray(t.legacy?.entities?.urls) ? t.legacy.entities.urls : []),
  ];
  const quotePermalink = t.legacy?.quoted_status_permalink?.url;

  for (const u of urlEntities) {
    if (typeof u?.url === 'string') {
      if (quotePermalink && u.url === quotePermalink) {
        text = text.replace(u.url, '');
      } else if (typeof u.expanded_url === 'string') {
        text = text.replace(u.url, u.expanded_url);
      }
    }
  }

  if (quotePermalink) {
    text = text.replace(quotePermalink, '');
  }

  // Strip trailing t.co links pointing to attached media
  text = text.replace(/(?:\s*https:\/\/t\.co\/[A-Za-z0-9]+)+\s*$/, '');
  return decodeHtmlEntities(text.trim());
}

function unwrapTweetResult(raw: any): any {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.__typename === 'TweetWithVisibilityResults' && raw.tweet) {
    return raw.tweet;
  }
  if (raw.__typename === 'TweetTombstone' || raw.__typename === 'TweetUnavailable') {
    return null;
  }
  return raw;
}

export function normalizeTweet(rawInput: any, socialContextText?: string, depth = 0): XPost | null {
  let t = unwrapTweetResult(rawInput);
  if (!t) return null;

  let repostedBy: string | undefined = socialContextText;
  const rtInner = unwrapTweetResult(
    t.retweeted_tweet_results?.result ||
      t.retweeted_status_results?.result ||
      t.legacy?.retweeted_status_result?.result
  );
  if (rtInner && rtInner.rest_id) {
    const reposterUser = t.core?.user_results?.result;
    const reposterHandle = reposterUser?.core?.screen_name || reposterUser?.legacy?.screen_name;
    if (reposterHandle) repostedBy = `@${reposterHandle}`;
    t = rtInner;
  }

  const id = String(t.rest_id || t.id_str || '');
  const userObj = t.core?.user_results?.result;
  const username: string = userObj?.core?.screen_name || userObj?.legacy?.screen_name || '';
  if (!id || !username) return null;

  const fullName: string = userObj?.core?.name || userObj?.legacy?.name || username;
  const avatarUrl: string = userObj?.avatar?.image_url || userObj?.legacy?.profile_image_url_https || '';
  const isVerified = Boolean(userObj?.is_blue_verified || userObj?.verification?.verified);

  let takenAt = 0;
  if (typeof t.details?.created_at_ms === 'number') {
    takenAt = Math.floor(t.details.created_at_ms / 1000);
  } else if (typeof t.legacy?.created_at === 'string') {
    const parsed = Date.parse(t.legacy.created_at);
    if (!Number.isNaN(parsed)) takenAt = Math.floor(parsed / 1000);
  }

  let quotedPost: QuotedPost | undefined;
  if (depth === 0) {
    const rawQuoted = t.quoted_tweet_results?.result || t.quoted_status_result?.result;
    const normQuoted = normalizeTweet(rawQuoted, undefined, 1);
    if (normQuoted) {
      quotedPost = {
        id: normQuoted.id,
        username: normQuoted.username,
        fullName: normQuoted.fullName,
        text: normQuoted.text,
        url: normQuoted.url,
        media: normQuoted.media,
      };
    }
  }

  const fav = t.counts?.favorite_count ?? t.legacy?.favorite_count ?? 0;
  const rep = t.counts?.reply_count ?? t.legacy?.reply_count ?? 0;
  const ret =
    (t.counts?.retweet_count ?? t.legacy?.retweet_count ?? 0) +
    (t.counts?.quote_count ?? t.legacy?.quote_count ?? 0);
  const views = Number(t.views?.count || 0) || 0;

  return {
    id,
    username,
    fullName,
    avatarUrl,
    isVerified,
    text: extractTweetText(t),
    takenAt,
    likeCount: fav,
    replyCount: rep,
    repostCount: ret,
    viewCount: views,
    media: extractMediaFromTweet(t),
    quotedPost,
    repostedBy,
    url: `https://x.com/${username}/status/${id}`,
  };
}

function isPromotedEntry(entry: any): boolean {
  const entryId = String(entry?.entry_id || entry?.entryId || '');
  if (entryId.includes('promoted') || entryId.startsWith('who-to-follow')) return true;
  const comp = entry?.content?.client_event_info?.component || '';
  if (comp.includes('promoted')) return true;
  const inner = entry?.content?.content || entry?.content?.itemContent;
  return Boolean(inner?.promotedMetadata || inner?.promoted_metadata);
}

function extractPostFromItemContent(itemContent: any): XPost | null {
  if (!itemContent) return null;
  if (itemContent.promotedMetadata || itemContent.promoted_metadata) return null;
  const socialText = itemContent.social_context?.text || itemContent.socialContext?.text;
  const rawTweet = itemContent.tweet_results?.result;
  return normalizeTweet(rawTweet, socialText);
}

export function parseTimelineInstructions(instructions: any[]): {
  chains: TweetChain[];
  bottomCursor: string | null;
} {
  const chains: TweetChain[] = [];
  const seen = new Set<string>();
  let bottomCursor: string | null = null;

  for (const inst of instructions || []) {
    const entries: any[] = Array.isArray(inst?.entries)
      ? inst.entries
      : inst?.entry
      ? [inst.entry]
      : [];

    for (const entry of entries) {
      if (isPromotedEntry(entry)) continue;
      const content = entry?.content;
      if (!content) continue;

      const typename = content.__typename || content.entryType;
      if (typename === 'TimelineTimelineCursor') {
        const cType = content.cursor_type || content.cursorType;
        if (cType === 'Bottom' && typeof content.value === 'string') {
          bottomCursor = content.value;
        }
      } else if (typename === 'TimelineTimelineItem') {
        const post = extractPostFromItemContent(content.content || content.itemContent);
        if (post && !seen.has(post.id)) {
          if (inst.__typename === 'TimelinePinEntry') {
            // here the social context is the "Pinned" label, not a reposter
            post.isPinned = true;
            post.repostedBy = undefined;
          }
          seen.add(post.id);
          chains.push({ id: post.id, posts: [post] });
        }
      } else if (typename === 'TimelineTimelineModule') {
        const modulePosts: XPost[] = [];
        for (const mItem of content.items || []) {
          const itemNode = mItem?.item;
          const post = extractPostFromItemContent(itemNode?.content || itemNode?.itemContent);
          if (post && !seen.has(post.id)) {
            seen.add(post.id);
            modulePosts.push(post);
          }
        }
        if (modulePosts.length > 0) {
          chains.push({ id: modulePosts[0].id, posts: modulePosts });
        }
      }
    }
  }

  return { chains, bottomCursor };
}

export function parseTweetDetailJson(json: any, focalId: string): PostDetailResult {
  const instructions = json?.data?.threaded_conversation_with_injections_v2?.instructions || [];
  const parents: XPost[] = [];
  let target: XPost | null = null;
  const replies: TweetChain[] = [];
  const seen = new Set<string>();

  for (const inst of instructions) {
    for (const entry of inst?.entries || []) {
      if (isPromotedEntry(entry)) continue;
      const content = entry?.content;
      const typename = content?.__typename || content?.entryType;

      if (typename === 'TimelineTimelineItem') {
        const post = extractPostFromItemContent(content.content || content.itemContent);
        if (!post || seen.has(post.id)) continue;
        seen.add(post.id);
        if (post.id === focalId) {
          target = post;
        } else if (!target) {
          parents.push(post);
        } else {
          replies.push({ id: post.id, posts: [post] });
        }
      } else if (typename === 'TimelineTimelineModule') {
        const modulePosts: XPost[] = [];
        for (const mItem of content.items || []) {
          const itemNode = mItem?.item;
          const post = extractPostFromItemContent(itemNode?.content || itemNode?.itemContent);
          if (!post || seen.has(post.id)) continue;
          seen.add(post.id);
          if (post.id === focalId) {
            target = post;
          } else if (!target) {
            parents.push(post);
          } else {
            modulePosts.push(post);
          }
        }
        if (modulePosts.length > 0) {
          replies.push({ id: modulePosts[0].id, posts: modulePosts });
        }
      }
    }
  }

  if (!target && json?.data?.tweet_result_by_rest_id?.result) {
    target = normalizeTweet(json.data.tweet_result_by_rest_id.result);
  }

  return { parents, target, replies };
}

export function parseUserProfile(json: any, username: string): UserProfile {
  const u = json?.data?.user_result_by_screen_name?.result;
  if (!u) {
    throw new Error(`找不到使用者 @${username}`);
  }
  if (u.__typename !== 'User') {
    throw new Error(`無法檢視 @${username}${u.unavailable_reason === 'Suspended' ? '：帳號已被停權' : ''}`);
  }

  let bio: string = u.profile_bio?.description || '';
  for (const link of u.profile_bio?.entities?.description?.urls || []) {
    if (typeof link?.url === 'string' && typeof link.expanded_url === 'string') {
      bio = bio.replace(link.url, () => link.expanded_url);
    }
  }

  return {
    username: u.core?.screen_name || username,
    fullName: u.core?.name || username,
    avatarUrl: u.avatar?.image_url || '',
    isVerified: Boolean(u.verification?.is_blue_verified || u.verification?.verified),
    isProtected: Boolean(u.privacy?.protected),
    bio: decodeHtmlEntities(bio.trim()),
    postCount: u.tweet_counts?.tweets ?? 0,
    followingCount: u.relationship_counts?.following ?? 0,
    followerCount: u.relationship_counts?.followers ?? 0,
  };
}

export class XClient {
  private cookies: ParsedXCookies | null = null;
  private queryIds = { ...DEFAULT_QUERY_IDS };
  private currentVariant: 'for_you' | 'following' = 'for_you';
  private bottomCursor: string | null = null;
  private seenIds: string[] = [];
  private imageCache = new Map<string, string>();
  private readonly maxImageCache = 150;

  public setCookieInput(raw: string): ParsedXCookies {
    this.cookies = parseXCookieInput(raw);
    this.bottomCursor = null;
    this.seenIds = [];
    return this.cookies;
  }

  public clearCookies(): void {
    this.cookies = null;
    this.bottomCursor = null;
    this.seenIds = [];
  }

  public hasCookies(): boolean {
    return this.cookies !== null;
  }

  private getApiHeaders(): Record<string, string> {
    if (!this.cookies) {
      throw new Error('尚未設定 X Cookie');
    }
    return {
      Authorization: WEB_BEARER,
      Cookie: this.cookies.cookieHeader,
      'x-csrf-token': this.cookies.csrfToken,
      'x-twitter-active-user': 'yes',
      'x-twitter-auth-type': 'OAuth2Session',
      'x-twitter-client-language': 'zh-tw',
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      Origin: 'https://x.com',
      Referer: 'https://x.com/home',
    };
  }

  private async callGraphql(
    opName: keyof typeof DEFAULT_QUERY_IDS,
    variables: Record<string, unknown>,
    retried = false
  ): Promise<any> {
    const qid = this.queryIds[opName];
    const url = `https://x.com/i/api/graphql/${qid}/${opName}?variables=${encodeURIComponent(
      JSON.stringify(variables)
    )}`;
    // the timeout signal also covers reading the body, so res.json() can throw TimeoutError too
    const toFriendly = (err: unknown): never => {
      if ((err as Error)?.name === 'TimeoutError') {
        throw new Error(`X API 請求逾時（超過 ${FETCH_TIMEOUT_MS / 1000} 秒），請稍後再試`);
      }
      throw err;
    };
    const res = await fetch(url, {
      headers: this.getApiHeaders(),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }).catch(toFriendly);

    if ((res.status === 400 || res.status === 404 || res.status === 422) && !retried) {
      await this.refreshQueryIds(opName);
      return this.callGraphql(opName, variables, true);
    }

    if (res.status === 401 || res.status === 403) {
      throw new Error(`X 認證失敗 (HTTP ${res.status})，請確認 auth_token 與 ct0 是否有效`);
    }
    if (res.status === 429) {
      throw new Error('X API 請求太頻繁 (HTTP 429)，請稍等幾分鐘再重新整理');
    }
    if (!res.ok) {
      throw new Error(`X API 回應錯誤 (HTTP ${res.status})`);
    }
    return res.json().catch(toFriendly);
  }

  private async refreshQueryIds(opName: keyof typeof DEFAULT_QUERY_IDS): Promise<void> {
    if (!this.cookies) return;
    // the profile timeline chunk is only listed in the HTML of a logged-out profile page
    const fromProfilePage = opName === 'UserOriginalsTimeline';
    try {
      const html = await (
        await fetch(fromProfilePage ? 'https://x.com/X' : 'https://x.com/home', {
          headers: {
            ...(fromProfilePage ? {} : { Cookie: this.cookies.cookieHeader }),
            'User-Agent': USER_AGENT,
            Accept: 'text/html',
          },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })
      ).text();
      let chunkList = html;
      if (!fromProfilePage) {
        const entryUrl = html.match(/https:\/\/abs\.twimg\.com\/x-web\/x-web\/entry-client-[^"'\s>]+\.js/)?.[0];
        if (!entryUrl) return;
        chunkList = await (await fetch(entryUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })).text();
      }
      const level1 = [...new Set([...chunkList.matchAll(/assets\/[A-Za-z0-9_.-]+\.js/g)].map(m => m[0]))];
      await Promise.all(
        level1.map(async ref => {
          try {
            const js = await (
              await fetch('https://abs.twimg.com/x-web/x-web/' + ref, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
            ).text();
            for (const m of js.matchAll(/params:\{id:`([^`]+)`[\s\S]{0,200}?name:`([^`]+)`/g)) {
              const id = m[1];
              const name = m[2] as keyof typeof DEFAULT_QUERY_IDS;
              if (name in this.queryIds) {
                this.queryIds[name] = id;
              }
            }
          } catch {
            // Ignore failed chunk
          }
        })
      );
    } catch {
      // Keep existing fallback queryIds
    }
  }

  public async fetchFeed(variant: 'for_you' | 'following'): Promise<FeedResult> {
    this.currentVariant = variant;
    this.bottomCursor = null;
    this.seenIds = [];
    return this.loadTimelinePage(null);
  }

  public async fetchMoreFeed(): Promise<FeedResult> {
    if (!this.bottomCursor) {
      return { chains: [], hasNextPage: false, isLoggedIn: Boolean(this.cookies?.hasAuth) };
    }
    return this.loadTimelinePage(this.bottomCursor);
  }

  private async loadTimelinePage(cursor: string | null): Promise<FeedResult> {
    const opName = this.currentVariant === 'following' ? 'HomeLatestTimelineQuery' : 'HomeTimeline';
    const json = await this.callGraphql(opName, {
      count: 20,
      cursor,
      seenTweetIds: this.seenIds.slice(-30),
      ...RELAY_PV,
    });

    const instructions = json?.data?.home?.home_timeline_urt?.instructions || [];
    const parsed = parseTimelineInstructions(instructions);
    this.bottomCursor = parsed.bottomCursor;

    for (const c of parsed.chains) {
      for (const p of c.posts) {
        this.seenIds.push(p.id);
      }
    }
    if (this.seenIds.length > 100) {
      this.seenIds = this.seenIds.slice(-100);
    }

    return {
      chains: parsed.chains,
      hasNextPage: Boolean(this.bottomCursor && parsed.chains.length > 0),
      isLoggedIn: Boolean(this.cookies?.hasAuth),
    };
  }

  public async fetchTweetDetail(tweetId: string): Promise<PostDetailResult> {
    if (!/^\d+$/.test(tweetId)) {
      throw new Error('無效的推文 ID');
    }
    const json = await this.callGraphql('TweetDetail', {
      focalTweetId: tweetId,
      cursor: null,
      rankingMode: null,
      referrer: null,
      withFocalTweet: true,
      ...RELAY_PV,
    });
    return parseTweetDetailJson(json, tweetId);
  }

  public async fetchUserProfile(username: string): Promise<UserProfile> {
    if (!/^\w+$/.test(username)) {
      throw new Error('無效的使用者名稱');
    }
    const json = await this.callGraphql('UserByScreenName', {
      screenName: username,
      withIdentity: true,
      __relay_internal__pv__xclientsfeaturesappviewercansendmoneyrelayprovider: false,
      __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true,
    });
    return parseUserProfile(json, username);
  }

  public async fetchUserPosts(username: string, cursor: string | null): Promise<UserPostsResult> {
    if (!/^\w+$/.test(username)) {
      throw new Error('無效的使用者名稱');
    }
    const json = await this.callGraphql('UserOriginalsTimeline', {
      count: 20,
      cursor,
      screenName: username,
      sortByMostLiked: false,
      ...PROFILE_POSTS_PV,
    });
    const instructions: any[] =
      json?.data?.user_result_by_screen_name?.result?.profile_user_originals_timeline?.timeline?.instructions || [];
    // X repeats the pinned post on every page
    const parsed = parseTimelineInstructions(
      cursor ? instructions.filter(i => i?.__typename !== 'TimelinePinEntry') : instructions
    );
    return { chains: parsed.chains, cursor: parsed.chains.length > 0 ? parsed.bottomCursor : null };
  }

  public async fetchImageDataUrl(url: string): Promise<string> {
    if (!isAllowedMediaHost(url)) {
      throw new Error('不允許載入非 X CDN (twimg.com) 網域的圖片');
    }
    const cached = this.imageCache.get(url);
    if (cached) {
      this.imageCache.delete(url);
      this.imageCache.set(url, cached);
      return cached;
    }

    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`圖片載入失敗 (${res.status})`);
    }
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) {
      throw new Error('回傳內容並非圖片');
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const dataUrl = `data:${contentType};base64,${buf.toString('base64')}`;

    if (this.imageCache.size >= this.maxImageCache) {
      const oldestKey = this.imageCache.keys().next().value;
      if (oldestKey) this.imageCache.delete(oldestKey);
    }
    this.imageCache.set(url, dataUrl);
    return dataUrl;
  }
}
