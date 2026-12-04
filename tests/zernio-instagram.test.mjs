import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/zernio-instagram.ts'], bundle: true, write: false, format: 'esm',
  platform: 'node', plugins: [{ name: 'admin-fixture', setup(b) {
    b.onResolve({ filter: /^\.\/(admin|membership|restrictions)$/ }, args => ({ path: args.path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const isAdmin = (_env, id) => id === 41; export const instagramDmMembershipPrompt = async () => null; export const userRestriction = async () => ({ restricted: false }); export const restrictionNotice = () => ({});' }));
  } }] });
const { instagramDmPanel, instagramDmRequest, instagramDmStart, instagramDmStore, resolveInstagramDm, instagramDmDeliveryGate, instagramDmManagement } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const origin = 'https://downloader.vexaagent.workers.dev';
const webhook = origin + '/instagram/dm/webhook';
const secret = 'fixture-api-key';
const profileId = 'c'.repeat(24);
const accountId = 'a'.repeat(24);
const connection = { profileId, accountId, username: 'vexasee.ai' };
const sign = (key, message) => createHmac('sha256', key).update(message).digest('hex');

function fixture() {
  const values = new Map(), db = new DatabaseSync(':memory:'), sent = [], queued = [], requests = [];
  const originalFetch = globalThis.fetch;
  let failReply = false, follows = true;
  const storage = {
    async get(key) { return values.get(key); },
    async put(key, value) { values.set(key, value); },
    sql: { exec(query, ...params) {
      if (/^SELECT/.test(query)) return { toArray: () => db.prepare(query).all(...params) };
      if (params.length) db.prepare(query).run(...params); else db.exec(query);
    } },
    transactionSync(fn) {
      db.exec('BEGIN');
      try { const result = fn(); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
  const env = { BOT_TOKEN: '123:fixture', ZERNIO_API: secret, WEBHOOK_SECRET: 'private-test',
    ADMIN_STATS: { getByName() { return { fetch: (url, opts) => instagramDmStore(new Request(url, opts), storage) }; } },
  };
  globalThis.fetch = async (target, opts) => {
    const url = new URL(target);
    const path = url.pathname;
    const body = opts?.body ? JSON.parse(opts.body) : undefined;
    requests.push({ path, method: opts?.method, body });
    if (path === '/api/v1/accounts') return Response.json({ accounts: [
      { _id: accountId, platform: 'instagram', username: 'VEXASEE.AI', profileId: { _id: profileId } },
      { _id: 'e'.repeat(24), platform: 'instagram', username: 'another', profileId },
    ] });
    if (path.endsWith('/health')) return Response.json({ status: 'healthy',
      permissions: { optional: [{ scope: 'instagram_business_manage_messages', granted: true }] } });
    if (path === '/api/v1/webhooks/settings' && opts?.method === 'POST') return Response.json({ success: true });
    if (path === '/api/v1/webhooks/settings') return Response.json({ webhooks: [{ _id: 'b'.repeat(24), url: 'https://other.invalid/webhook' }] });
    if (path.startsWith(`/api/v1/accounts/${accountId}/follow-status/`)) {
      assert.match(url.searchParams.get('refresh'), /^(true|false)$/);
      return Response.json({ isFollower: typeof follows === 'function' ? follows(path.split('/').at(-1)) : follows, username: 'test.account' });
    }
    if (path.endsWith('/getMe')) return Response.json({ result: { username: 'FixtureBot' } });
    if (path.endsWith('/attachments/0')) {
      assert.equal(opts.redirect, 'manual');
      assert.equal(url.searchParams.get('accountId'), accountId);
      return Response.redirect('https://scontent.cdninstagram.com/example.mp4', 302);
    }
    if (url.hostname === 'scontent.cdninstagram.com') {
      assert.equal(opts.method, 'HEAD');
      assert.equal(opts.headers, undefined);
      return new Response(null, { headers: { 'content-type': 'video/mp4', 'content-length': '1500' } });
    }
    if (path.endsWith('/messages')) {
      if (failReply) { failReply = false; return Response.json({}, { status: 429 }); }
      sent.push(body); return Response.json({ success: true });
    }
    if (/\/(sendMessage|editMessageText|answerCallbackQuery)$/.test(path)) return Response.json({ ok: true });
    throw new Error('Unexpected request ' + path);
  };
  const queue = async (...args) => queued.push(args);
  const event = (messageId, from = 8192, account = accountId) => ({
    event: 'message.received', account: { accountId: account },
    message: { platform: 'instagram', direction: 'incoming', platformMessageId: messageId,
      conversationId: 'conversation', sender: { id: String(from) },
      attachments: [{ type: 'video', originalType: 'ig_reel', url: 'https://scontent.cdninstagram.com/expired.mp4' }],
    },
  });
  const receive = (payload, valid = true) => {
    const body = JSON.stringify(payload);
    return instagramDmRequest(new Request(webhook, { method: 'POST', body,
      headers: { 'x-zernio-signature': valid ? sign(sign(secret, webhook), body) : '0'.repeat(64) },
    }), env, queue);
  };
  const pair = (token, chatId, from = chatId) =>
    instagramDmStart(env, { chat: { id: chatId }, from: { id: from }, message_id: 17, text: '/start igdm_' + token }, queue);
  return { env, requests, values, db, sent, queued, event, receive, pair, activate: () => values.set('connection', connection),
    followStatus: value => { follows = value; },
    failReply: () => { failReply = true; }, close() { globalThis.fetch = originalFetch; db.close(); } };
}

test('admin reuses the requested Instagram account and adds a scoped webhook alongside existing endpoints', async () => {
  const f = fixture();
  try {
    await instagramDmPanel(f.env, 'admin:igdm:connect', 42, 42);
    assert.equal(f.requests.length, 0);
    const panel = await instagramDmPanel(f.env, 'admin:igdm:connect', 41, 41);
    assert.match(panel.text, /VEXASEE\.AI/);
    const hook = f.requests.find(r => r.method === 'POST');
    assert.equal(hook.path, '/api/v1/webhooks/settings');
    assert.deepEqual(hook.body.accountIds, [accountId]);
    assert.deepEqual(hook.body.profileIds, [profileId]);
    assert.deepEqual(hook.body.events, ['message.received']);
    assert.equal(hook.body.secret, sign(secret, webhook));
    assert.equal(f.values.get('connection').accountId, accountId);
  } finally { f.close(); }
});

test('switch and disconnect require a private, explicitly authorized change and do not leave the old sender linked', async () => {
  const f = fixture();
  const chatId = 111;
  const menu = (data, actor = chatId, chat = chatId) => instagramDmManagement(f.env, data
    ? { callback_query: { id: 'click', from: { id: actor }, data: 'igconnect:' + data, message: { message_id: 17, chat: { id: chat } } } }
    : { message: { text: '/instagram', from: { id: actor }, chat: { id: chat } } });
  const lastToken = () => f.sent.at(-1).buttons[1].url.match(/igdm_([a-f0-9]{32})/)[1];
  try {
    f.activate();
    await f.receive(f.event('first', 8192));
    const old = lastToken();
    await f.pair(old, chatId);
    await menu();
    assert.match(f.requests.at(-1).body.text, /@test\.account/);
    await f.receive(f.event('second', 8193));
    const replacement = lastToken();
    await f.pair(replacement, chatId);
    assert.match(f.requests.at(-1).body.text, /تغییر حساب/);
    await menu('change');
    assert.equal(f.requests.at(-1).body.message_id, 17);
    await menu('cancel-change');
    await f.pair(replacement, chatId);
    await f.receive(f.event('old-remains', 8192));
    assert.deepEqual(f.queued.map(([dm]) => dm.messageId), ['first', 'old-remains']);
    await menu('change');
    await f.pair(replacement, chatId);
    await f.receive(f.event('old-stopped', 8192));
    await f.pair(old, chatId);
    await f.receive(f.event('new-delivery', 8193));
    assert.deepEqual(f.queued.map(([dm]) => dm.messageId), ['first', 'old-remains', 'second', 'new-delivery']);
    const switched = await instagramDmPanel(f.env, 'admin:igdm:stats', 41, 41);
    assert.match(switched.text, /فعال‌سازی با فالو تأییدشده تا امروز · ۱ نفر/);
    await menu('disconnect', 222);
    await f.receive(f.event('still-connected', 8193));
    assert.equal(f.queued.at(-1)[0].messageId, 'still-connected');
    await menu('confirm');
    assert.match(f.requests.at(-1).body.text, /قطع بشه/);
    await menu('disconnect');
    assert.match(f.requests.at(-1).body.text, /قطع شد/);
    await f.pair(replacement, chatId);
    await f.receive(f.event('new-stopped', 8193));
    assert.equal(f.queued.at(-1)[0].messageId, 'still-connected');
    assert.match((await instagramDmDeliveryGate(f.env, chatId, f.queued.at(-1)[0])).text, /وصل نیست/);
    const disconnected = await instagramDmPanel(f.env, 'admin:igdm:stats', 41, 41);
    assert.match(disconnected.text, /فعال‌سازی با فالو تأییدشده تا امروز · ۱ نفر/);
    assert.match(disconnected.text, /از همین کاربران، هنوز متصل به تلگرام · ۰ نفر/);
  } finally { f.close(); }
});

test('admin activation stats backfill old links in batches and count only explicit follow confirmations once', async () => {
  const f = fixture();
  try {
    f.activate();
    await f.receive(f.event('unclaimed-token', 7));
    const add = f.db.prepare('INSERT INTO ig_dm_pair(account,sender,expires,chat) VALUES(?,?,0,?)');
    for (const [sender, chat] of [[11, 80], [12, 80], [13, 81], [14, 82], [15, 83], [16, 84]])
      add.run(accountId, String(sender), chat);
    add.run('e'.repeat(24), 'foreign-account', 85);
    f.followStatus(sender => ['11', '12', '16'].includes(sender) ? true : sender === '13' ? false : null);
    const checkedSenders = () => f.requests.filter(r => r.path.includes('/follow-status/')).map(r => r.path.split('/').at(-1));
    await instagramDmPanel(f.env, 'admin:igdm:stats', 42, 42);
    await instagramDmPanel(f.env, 'admin:igdm:stats', -100, 41);
    assert.deepEqual(checkedSenders(), []);
    const first = await instagramDmPanel(f.env, 'admin:igdm:stats', 41, 41);
    assert.match(first.text, /فعال‌سازی با فالو تأییدشده تا امروز · ۱ نفر/);
    assert.match(first.text, /متصل به تلگرام، بدون تأیید ثبت‌شده · ۴ نفر/);
    assert.deepEqual(checkedSenders(), ['11', '12', '13', '14', '15']);
    const next = first.reply_markup.inline_keyboard[0][0].callback_data;
    assert.match(next, /^admin:igdm:stats:\d+$/);
    const second = await instagramDmPanel(f.env, next, 41, 41);
    assert.match(second.text, /فعال‌سازی با فالو تأییدشده تا امروز · ۲ نفر/);
    assert.match(second.text, /متصل به تلگرام، بدون تأیید ثبت‌شده · ۳ نفر/);
    assert.equal(checkedSenders().at(-1), '16');

    f.followStatus(true);
    await instagramDmDeliveryGate(f.env, 81, { ...f.event('new-dm', 13).message, accountId, senderId: '13' });
    assert.ok(f.db.prepare('SELECT chat FROM ig_dm_verified_activation WHERE chat = 81').get());
  } finally { f.close(); }
});

test('only signed messages for the selected account are paired and a second Telegram chat cannot claim the link', async () => {
  const f = fixture();
  try {
    f.activate();
    assert.equal((await f.receive(f.event('one'), false)).status, 403);
    await f.receive(f.event('one', 8192, 'b'.repeat(24)));
    assert.equal(f.sent.length, 0);
    f.failReply();
    assert.equal((await f.receive(f.event('one'))).status, 503);
    assert.equal((await f.receive(f.event('one'))).status, 200);
    await f.receive(f.event('one'));
    await f.receive(f.event('two'));
    assert.equal(f.sent.length, 1);
    assert.match(f.sent[0].message, /1\. Follow @vexasee\.ai\./);
    assert.match(f.sent[0].message, /2\. Tap Connect Telegram/);
    assert.doesNotMatch(f.sent[0].message, /https:\/\//);
    assert.deepEqual(f.sent[0].buttons.map(button => button.title), ['Follow @vexasee.ai', 'Connect Telegram']);
    const token = f.sent[0].buttons[1].url.match(/igdm_([a-f0-9]{32})/)[1];
    await f.pair(token, 111, 222);
    assert.equal(f.queued.length, 0);
    await f.pair(token, 111);
    await f.pair(token, 222);
    await f.receive(f.event('three'));
    assert.deepEqual(f.queued.map(([dm, chatId, reply]) => [dm.messageId, chatId, reply]),
      [['one', 111, 17], ['two', 111, 17], ['three', 111, undefined]]);
    assert.ok(!JSON.stringify([...f.values]).includes('expired.mp4'));
    const media = await resolveInstagramDm(f.env, f.queued[0][0]);
    assert.deepEqual(media, [{ kind: 'video', url: 'https://scontent.cdninstagram.com/example.mp4', width: 0, height: 0, size: 1500 }]);
  } finally { f.close(); }
});

test('only a verified follower may claim a connection or download from a linked Direct account', async () => {
  const f = fixture();
  try {
    f.activate();
    f.followStatus(false);
    await f.receive(f.event('first', 8192));
    const token = f.sent[0].buttons[1].url.match(/igdm_([a-f0-9]{32})/)[1];
    await f.pair(token, 111);
    assert.equal(f.queued.length, 0);
    assert.match(f.requests.at(-1).body.text, /فالو کن/);
    f.followStatus(null);
    await f.pair(token, 111);
    assert.equal(f.queued.length, 0);
    assert.match(f.requests.at(-1).body.text, /نتونستم فالو بودنت رو بررسی کنم/);
    f.followStatus(true);
    await f.pair(token, 222);
    assert.equal(f.queued[0][1], 222);
    const [dm] = f.queued[0];
    assert.equal(await instagramDmDeliveryGate(f.env, 222, dm), null);
    assert.ok(f.requests.some(r => r.path === `/api/v1/accounts/${accountId}/follow-status/8192`));
    f.followStatus(false);
    assert.match((await instagramDmDeliveryGate(f.env, 222, dm)).text, /فالو کن/);
    assert.match(f.sent.at(-1).message, /Follow @vexasee\.ai/);
    assert.deepEqual(f.sent.at(-1).buttons, [{ type: 'url', title: 'Follow @vexasee.ai', url: 'https://www.instagram.com/vexasee.ai/' }]);
    f.followStatus(null);
    assert.match((await instagramDmDeliveryGate(f.env, 222, dm)).text, /نتونستم فالو بودنت رو بررسی کنم/);
  } finally { f.close(); }
});

test('Direct download workflows check the follow before trying providers and restrict the session fallback to public media', async () => {
  const { outputFiles } = await build({ entryPoints: ['src/youtube-main.ts'], bundle: true, write: false,
    format: 'esm', platform: 'node', plugins: [{ name: 'workflow-runtime', setup(b) {
      b.onResolve({ filter: /^(cloudflare:workers|@cloudflare\/containers)$/ }, args => ({ path: args.path, namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: args.path === 'cloudflare:workers'
        ? 'export class DurableObject {} export class WorkflowEntrypoint { constructor(_ctx, env) { this.env = env; } }'
        : 'export class Container {} export function getContainer() { throw Error("Unexpected container download"); }' }));
    } }] });
  const { YoutubeDownloadWorkflow } =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
  const permalink = 'https://www.instagram.com/reel/BA/';
  const media = 'https://scontent.cdninstagram.com/session.mp4';
  let provider = 'brightdata';
  const env = { BOT_TOKEN: 'fixture', ADMIN_IDS: '42', ZERNIO_API: secret,
    BRIGHTDATA_API_KEY: 'fixture', APIFY_API_TOKEN: 'fixture',
    INSTAGRAM_SESSIONID: '42:fixture',
    ADMIN_STATS: { getByName() { return { async fetch(url, init) {
      if (new URL(url).pathname === '/instagram-dm-store')
        return Response.json(JSON.parse(init.body).action === 'linked' ? { linked: true } : connection);
      if (new URL(url).pathname === '/instagram-api') return Response.json({
        posts: { provider, account: 1 }, stories: { provider: 'apify', account: 1 },
      });
      return Response.json({ ok: true });
    } }; } },
  };
  const originalFetch = globalThis.fetch;
  try {
    for (const [selectedProvider, isPrivate, isFollower = true] of [
      ['brightdata', false], ['apify', false], ['brightdata', true], ['brightdata', undefined],
      ['brightdata', false, false], ['brightdata', false, null],
    ]) {
      provider = selectedProvider;
      const attempts = [], sent = [];
      globalThis.fetch = async (target, opts) => {
        const url = new URL(target);
        if (url.hostname === 'zernio.com') {
          if (url.pathname.includes('/follow-status/')) return Response.json({ isFollower });
          if (url.pathname.endsWith('/messages')) return Response.json({ success: true });
          return new Response(null, { status: 404 });
        }
        if (url.hostname === 'api.brightdata.com') {
          attempts.push('brightdata');
          return Response.json([{ error: 'Page unavailable', error_code: 'dead_page' }]);
        }
        if (url.hostname === 'api.apify.com') {
          attempts.push('apify');
          return Response.json({}, { status: 403 });
        }
        if (url.hostname === 'i.instagram.com') {
          attempts.push('session');
          assert.equal(url.pathname, '/api/v1/media/64/info/');
          return Response.json({ items: [{ pk: '64', user: { is_private: isPrivate },
            media_type: 2, video_versions: [{ url: media, width: 720, height: 1280 }] }] });
        }
        if (url.href === media) return new Response(null, { headers: { 'content-length': '1500' } });
        assert.equal(url.hostname, 'api.telegram.org');
        if (url.pathname.endsWith('/sendVideo')) sent.push(JSON.parse(opts.body));
        return Response.json({ ok: true, result: { message_id: 10 } });
      };
      const workflow = new YoutubeDownloadWorkflow({}, env);
      await workflow.run({ payload: { id: 'igdl-42-123-42', chatId: 42, userId: 42, requestMessageId: 17,
        url: permalink, instagramDm: { accountId, senderId: 'sender', conversationId: 'conversation',
          messageId: 'reel', permalink, attachments: [{ index: 0, kind: 'video' }] } } },
      { do: (_name, options, execute) => (execute ?? options)() });
      assert.deepEqual(attempts, isFollower === true ? [provider, 'session'] : []);
      assert.deepEqual(sent.map(send => [send.chat_id, send.video]), isFollower === true && isPrivate === false ? [[42, media]] : []);
    }
  } finally { globalThis.fetch = originalFetch; }
});
