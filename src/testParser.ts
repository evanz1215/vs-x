import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createLimiter, extractTranslationResult, looksUntranslated, translateWithClaudeCli } from './translator';
import { XClient, parseXCookieInput } from './xClient';

async function run(): Promise<void> {
  // 1. Unit checks for all 3 cookie formats
  const jsonParsed = parseXCookieInput(
    JSON.stringify([
      { name: 'auth_token', value: 'tok123', domain: '.x.com' },
      { name: 'ct0', value: 'csrf456', domain: 'x.com' },
      { name: 'other', value: 'skip', domain: '.example.com' },
    ])
  );
  assert.strictEqual(jsonParsed.hasAuth, true);
  assert.strictEqual(jsonParsed.csrfToken, 'csrf456');
  assert.strictEqual(jsonParsed.count, 2);

  const netscapeParsed = parseXCookieInput(
    [
      '# Netscape HTTP Cookie File',
      '#HttpOnly_.x.com\tTRUE\t/\tTRUE\t1900000000\tauth_token\tat999',
      '.x.com\tTRUE\t/\tTRUE\t1900000000\tct0\tct888',
    ].join('\n')
  );
  assert.strictEqual(netscapeParsed.hasAuth, true);
  assert.strictEqual(netscapeParsed.csrfToken, 'ct888');

  const rawParsed = parseXCookieInput('Cookie: auth_token=a1; ct0=c1');
  assert.strictEqual(rawParsed.hasAuth, true);

  // 2. Security boundary check: reject SSRF / non-twimg hosts & invalid model arguments
  const client = new XClient();
  await assert.rejects(() => client.fetchImageDataUrl('http://127.0.0.1:8080/a.png'));
  await assert.rejects(() => client.fetchImageDataUrl('https://evil.example.com/a.jpg'));
  await assert.rejects(() => translateWithClaudeCli('hello', 'haiku; rm -rf /'));
  assert.strictEqual(extractTranslationResult('preamble\n<result>你好世界</result>'), '你好世界');
  const jaSrc = '12月に入ったからさまざまな媒体が一年の振り返りをはじめたわね！';
  assert.strictEqual(looksUntranslated(jaSrc, jaSrc), true, 'echoed source must be detected');
  assert.strictEqual(looksUntranslated(jaSrc, ' ' + jaSrc + '\n'), true, 'echo with whitespace must be detected');
  assert.strictEqual(looksUntranslated(jaSrc, '進入12月了，各家媒體都開始做年度回顧了呢！'), false);
  assert.strictEqual(looksUntranslated('Hello world', '你好，世界'), false);
  assert.strictEqual(looksUntranslated('Hello world', 'Hello world'), true);
  // claudePath picks the executable to run, so workspace settings must not override it
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.strictEqual(pkg.contributes.configuration.properties['vsX.claudePath'].scope, 'machine');

  // X API timeout / 429: stub fetch, record every call's signal, restore afterwards
  const realFetch = globalThis.fetch;
  const signals: unknown[] = [];
  const urls: string[] = [];
  let stub: (url: string) => Promise<Response> = async () => new Response('');
  globalThis.fetch = ((url: unknown, init?: RequestInit) => {
    urls.push(String(url));
    signals.push(init?.signal);
    return stub(String(url));
  }) as typeof fetch;
  try {
    const stubClient = new XClient();
    stubClient.setCookieInput('auth_token=a1; ct0=c1');
    stub = async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    };
    await assert.rejects(() => stubClient.fetchFeed('for_you'), (e: Error) => e.message.includes('逾時'));
    stub = async () => new Response('', { status: 429 });
    await assert.rejects(
      () => stubClient.fetchFeed('for_you'),
      (e: Error) => e.message.includes('429') && e.message.includes('太頻繁')
    );
    // headers arrive but the body read times out
    stub = async () =>
      ({
        status: 200,
        ok: true,
        json: async () => {
          throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        },
      } as unknown as Response);
    await assert.rejects(() => stubClient.fetchFeed('for_you'), (e: Error) => e.message.includes('逾時'));
    // 404 triggers refreshQueryIds (home -> entry-client -> chunk) then a retry
    const entryUrl = 'https://abs.twimg.com/x-web/x-web/entry-client-abc.js';
    stub = async url => {
      if (url === 'https://x.com/home') return new Response(`<script src="${entryUrl}"></script>`);
      if (url === entryUrl) return new Response('import("assets/chunk1.js")');
      if (url === 'https://abs.twimg.com/x-web/x-web/assets/chunk1.js') return new Response('');
      return new Response('', { status: 404 });
    };
    const before404 = urls.length;
    await assert.rejects(() => stubClient.fetchFeed('for_you'), /HTTP 404/);
    assert.deepStrictEqual(urls.slice(before404).map(u => u.split('?')[0]), [
      'https://x.com/i/api/graphql/aZwkBSVPlVqZDyKiZpmOGQ/HomeTimeline',
      'https://x.com/home',
      entryUrl,
      'https://abs.twimg.com/x-web/x-web/assets/chunk1.js',
      'https://x.com/i/api/graphql/aZwkBSVPlVqZDyKiZpmOGQ/HomeTimeline',
    ]);
    stub = async () => new Response('', { status: 500 });
    await assert.rejects(() => stubClient.fetchImageDataUrl('https://pbs.twimg.com/a.jpg'), /500/);
    assert.strictEqual(signals.length, 9);
    signals.forEach((s, i) => assert.ok(s instanceof AbortSignal, `fetch call ${i} has no AbortSignal`));

    // Profile page: header fields, pinned label, pinned post not repeated on page 2, unavailable accounts
    const userJson = (result: unknown) => new Response(JSON.stringify({ data: { user_result_by_screen_name: { result } } }));
    const tweetEntry = (id: string, social?: string) => ({
      entryId: `tweet-${id}`,
      content: {
        __typename: 'TimelineTimelineItem',
        itemContent: {
          social_context: social ? { text: social } : undefined,
          tweet_results: { result: { rest_id: id, core: { user_results: { result: { core: { screen_name: 'nasa' } } } } } },
        },
      },
    });
    stub = async () =>
      userJson({
        profile_user_originals_timeline: {
          timeline: {
            instructions: [
              { __typename: 'TimelinePinEntry', entry: tweetEntry('1', '已釘選') },
              {
                __typename: 'TimelineAddEntries',
                entries: [
                  tweetEntry('2'),
                  { content: { __typename: 'TimelineTimelineCursor', cursor_type: 'Bottom', value: 'next' } },
                ],
              },
            ],
          },
        },
      });
    const page1 = await stubClient.fetchUserPosts('nasa', null);
    assert.deepStrictEqual(page1.chains.map(c => c.id), ['1', '2']);
    assert.strictEqual(page1.chains[0].posts[0].isPinned, true);
    assert.strictEqual(page1.chains[0].posts[0].repostedBy, undefined);
    assert.strictEqual(page1.cursor, 'next');
    const page2 = await stubClient.fetchUserPosts('nasa', 'next');
    assert.deepStrictEqual(page2.chains.map(c => c.id), ['2']);

    stub = async () =>
      userJson({
        __typename: 'User',
        core: { name: 'NASA', screen_name: 'NASA' },
        profile_bio: {
          description: 'a &amp; b https://t.co/x',
          entities: { description: { urls: [{ url: 'https://t.co/x', expanded_url: 'https://nasa.gov' }] } },
        },
        relationship_counts: { followers: 5, following: 3 },
      });
    const profile = await stubClient.fetchUserProfile('nasa');
    assert.strictEqual(profile.bio, 'a & b https://nasa.gov');
    assert.strictEqual(profile.followerCount, 5);
    stub = async () => userJson({ __typename: 'UserUnavailable', unavailable_reason: 'Suspended' });
    await assert.rejects(() => stubClient.fetchUserProfile('nasa'), /停權/);
    stub = async () => new Response('{"data":{}}');
    await assert.rejects(() => stubClient.fetchUserProfile('nasa'), /找不到/);
    await assert.rejects(() => stubClient.fetchUserProfile('a/b'), /無效/);
    await assert.rejects(() => stubClient.fetchUserPosts('a/b', null), /無效/);

    // a stale profile query id is refreshed from the profile page's own chunks
    stub = async url => {
      if (url === 'https://x.com/X') return new Response('<link href="https://abs.twimg.com/x-web/x-web/assets/p1.js">');
      if (url.endsWith('/assets/p1.js')) {
        return new Response('params:{id:`newId`,metadata:{},name:`UserOriginalsTimeline`');
      }
      return url.includes('/newId/') ? userJson({}) : new Response('', { status: 404 });
    };
    assert.deepStrictEqual(await stubClient.fetchUserPosts('nasa', null), { chains: [], cursor: null });
  } finally {
    globalThis.fetch = realFetch;
  }

  // Translation limiter: 5 jobs, at most 2 running at once, a failing job must not block the rest
  const limit = createLimiter(2);
  let running = 0;
  let peak = 0;
  const job = (i: number) => limit(async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise(r => setTimeout(r, 20));
    running--;
    if (i === 1) throw new Error('boom');
    return i;
  });
  const settled = await Promise.allSettled([0, 1, 2, 3, 4].map(job));
  assert.strictEqual(peak, 2);
  assert.deepStrictEqual(
    settled.map(s => (s.status === 'fulfilled' ? s.value : (s.reason as Error).message)),
    [0, 'boom', 2, 3, 4]
  );
  assert.strictEqual(running, 0);

  console.log('[PASS] X Cookie 3-format parser, translator tag extraction & security boundary checks');

  // 2.5 Live Claude CLI translation check
  const tr = await translateWithClaudeCli('ずっと忘れない最高のアイドル！', 'haiku');
  assert.ok(tr.length > 0 && !tr.includes('<result>'), `Unexpected translation output: ${tr}`);
  console.log('[PASS] Live Claude CLI haiku translation:', tr);

  // 3. Live end-to-end check if Downloads/x.com_cookies.txt exists
  const dlCookie = path.join(os.homedir(), 'Downloads', 'x.com_cookies.txt');
  if (fs.existsSync(dlCookie)) {
    const info = client.setCookieInput(fs.readFileSync(dlCookie, 'utf8'));
    assert.strictEqual(info.hasAuth, true, 'Downloads x.com_cookies.txt should have auth_token & ct0');

    const feed = await client.fetchFeed('for_you');
    assert.ok(feed.chains.length >= 5, `Expected >= 5 tweets, got ${feed.chains.length}`);
    assert.strictEqual(feed.hasNextPage, true, 'Expected pagination cursor');

    const more = await client.fetchMoreFeed();
    assert.ok(more.chains.length >= 3, `Expected >= 3 paginated tweets, got ${more.chains.length}`);

    const first = feed.chains[0].posts[0];
    const detail = await client.fetchTweetDetail(first.id);
    assert.ok(detail.target !== null, 'TweetDetail should resolve focal tweet');

    const profile = await client.fetchUserProfile(first.username);
    assert.strictEqual(profile.username, first.username);
    const posts = await client.fetchUserPosts(first.username, null);
    assert.ok(posts.chains.length > 0, 'Profile page should list posts');

    if (first.avatarUrl) {
      const dataUrl = await client.fetchImageDataUrl(first.avatarUrl);
      assert.ok(dataUrl.startsWith('data:image/'), 'Avatar proxy should return data:image/*');
    }

    console.log(
      `[PASS] Live X check: feed=${feed.chains.length}, nextPage=${more.chains.length}, detailReplies=${detail.replies.length}, profilePosts=${posts.chains.length}`
    );
  }
}

run().catch(err => {
  console.error('[FAIL]', err);
  process.exit(1);
});
