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

    if (first.avatarUrl) {
      const dataUrl = await client.fetchImageDataUrl(first.avatarUrl);
      assert.ok(dataUrl.startsWith('data:image/'), 'Avatar proxy should return data:image/*');
    }

    console.log(
      `[PASS] Live X check: feed=${feed.chains.length}, nextPage=${more.chains.length}, detailReplies=${detail.replies.length}`
    );
  }
}

run().catch(err => {
  console.error('[FAIL]', err);
  process.exit(1);
});
