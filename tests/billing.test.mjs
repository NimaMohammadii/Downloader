import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({ stdin: { contents: 'export * from "./src/billing"; export * from "./src/billing-store"; export * from "./src/toman-checkout";',
  resolveDir: process.cwd(), loader: 'ts' }, platform: 'node', bundle: true, format: 'esm', write: false,
  plugins: [{ name: 'fixed-user-language', setup(plugin) {
    plugin.onResolve({ filter: /^\.\/localization$/ }, args => ({ path: args.path, namespace: 'stub' }));
    plugin.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const currentLanguage=()=>"fa"; export const userLanguage=async()=>"fa"; export const isLanguage=v=>["fa","en","ru"].includes(v);' }));
  } }] });
const { billingStore, handleBillingUpdate, sendWithinAllowance, handleTomanUpdate, handleTomanWeb } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

function fixture() {
  const dbs = new Map();
  const env = { BOT_TOKEN: 'fixture', BILLING_ENABLED: '1', ADMIN_STATS: { getByName(name) {
    let db = dbs.get(name);
    if (!db) dbs.set(name, db = new DatabaseSync(':memory:'));
    return { fetch: (url, opts) => billingStore(new Request(url, opts), {
      sql: { exec(sql, ...params) {
        if (/^SELECT/.test(sql)) {
          const stmt = db.prepare(sql);
          return { one: () => stmt.get(...params), toArray: () => stmt.all(...params) };
        }
        if (params.length) db.prepare(sql).run(...params);
        else db.exec(sql);
      } },
      transactionSync(fn) {
        db.exec('BEGIN');
        try { const result = fn(); db.exec('COMMIT'); return result; }
        catch (error) { db.exec('ROLLBACK'); throw error; }
      },
    }) };
  } } };
  return { env, action: async (body, id = 42) =>
    (await env.ADMIN_STATS.getByName(`billing:${id}`).fetch('https://billing/billing', {
      method: 'POST', body: JSON.stringify(body),
    })).json(), close: () => { for (const db of dbs.values()) db.close(); } };
}
const key = (n) => n.toString(16).padStart(32, '0');
const hold = (id, kind, amount) => ({ op: 'hold', id: key(id), kind, amount });

test('one 300 MB quota across sources, with atomic reservations, actual delivery and Tehran midnight', async () => {
  const f = fixture();
  let now = Date.parse('2026-12-03T20:29:00Z');
  const clock = Date.now;
  Date.now = () => now;
  try {
    assert.equal((await f.action(hold(1, 'bytes', 250_000_000))).ok, true);
    assert.equal((await f.action(hold(2, 'bytes', 50_000_001))).ok, false);
    await f.action({ op: 'use', id: key(1), amount: 240_000_000 });
    assert.equal((await f.action({ op: 'account' })).bytes, 60_000_000);
    assert.equal((await f.action(hold(2, 'bytes', 60_000_000))).ok, true);
    await f.action({ op: 'release', id: key(2) });
    assert.equal((await f.action({ op: 'account' })).bytes, 60_000_000);
    assert.equal((await f.action({ op: 'account' }, 43)).bytes, 300_000_000);
    now += 60_000;
    assert.equal((await f.action({ op: 'account' })).bytes, 300_000_000);
  } finally { Date.now = clock; f.close(); }
});

test('Stars invoices grant only the buyer one plan hour and exact extra hours, once per charge', async () => {
  const f = fixture(), sent = [];
  const fetch = globalThis.fetch;
  globalThis.fetch = async (target, options) => {
    sent.push({ method: new URL(target).pathname.split('/').at(-1), body: JSON.parse(options.body) });
    return Response.json({ ok: true, result: { message_id: 7 } });
  };
  const click = (data) => handleBillingUpdate(f.env, { callback_query: {
    id: 'click', from: { id: 42 }, data, message: { message_id: 6, chat: { id: 42 } },
  } }, 900);
  const payment = (terms, actor, charge) => handleBillingUpdate(f.env, { message: {
    from: { id: actor }, chat: { id: actor }, successful_payment: { ...terms, telegram_payment_charge_id: charge },
  } }, 900);
  try {
    await click('billing:plan');
    const plan = sent.findLast(call => call.method === 'sendInvoice').body;
    assert.equal(plan.prices[0].amount, 47);
    const terms = { currency: 'XTR', total_amount: 47, invoice_payload: plan.payload };
    const checkout = (from, total_amount) => handleBillingUpdate(f.env, {
      pre_checkout_query: { ...terms, id: 'pre', from: { id: from }, total_amount },
    }, 900);
    await checkout(43, 47);
    assert.equal(sent.at(-1).body.ok, false);
    await checkout(42, 46);
    assert.equal(sent.at(-1).body.ok, false);
    await checkout(42, 47);
    assert.equal(sent.at(-1).body.ok, true);
    assert.equal(await payment(terms, 43, 'other-charge'), null);
    await payment(terms, 42, 'plan-charge');
    await payment(terms, 42, 'plan-charge');
    assert.equal((await f.action({ op: 'account' })).seconds, 3600);
    assert.equal((await f.action(hold(2, 'bytes', 2_000_000_000))).unlimited, true);
    await click('billing:hours:2');
    assert.ok(sent.at(-1).body.reply_markup.inline_keyboard[0].some(button => button.callback_data === 'billing:hours:3'));
    await click('billing:add:2');
    const extra = sent.findLast(call => call.method === 'sendInvoice').body;
    assert.equal(extra.prices[0].amount, 70);
    await payment({ currency: 'XTR', total_amount: 70, invoice_payload: extra.payload }, 42, 'extra-charge');
    assert.equal((await f.action(hold(3, 'seconds', 600))).ok, true);
    await f.action({ op: 'release', id: key(3) });
    assert.equal((await f.action(hold(4, 'seconds', 121))).ok, true);
    assert.equal((await f.action({ op: 'use', id: key(4) })).seconds, 10_679);
    assert.equal((await f.action({ op: 'use', id: key(4) })).changed, false);
    await f.action({ op: 'refund', id: extra.payload.split(':').at(-1), charge: 'extra-charge', stars: 70 });
    assert.equal((await f.action({ op: 'account' })).seconds, 3_479);
  } finally { globalThis.fetch = fetch; f.close(); }
});

test('Worker sends cannot consume allowance on a definitive failed delivery', async () => {
  const f = fixture();
  try {
    const send = (size, callback) => sendWithinAllowance(f.env, 42, size, callback, v => v.size);
    await assert.rejects(send(150_000_000, async () => { throw new Error('test delivery failed'); }), /test delivery failed/);
    assert.equal((await f.action({ op: 'account' })).bytes, 300_000_000);
    await send(250_000_000, async () => ({ size: 245_000_000 }));
    assert.equal((await f.action({ op: 'account' })).bytes, 55_000_000);
  } finally { f.close(); }
});

test('external receipt checkout requires the account login and only the owner can credit a receipt once', async () => {
  const f = fixture(), sent = [];
  f.env.TOMAN_CARD_NUMBER = '1111222233334444';
  const owner = 900, otherAdmin = 901;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (target, options) => {
    sent.push({ method: new URL(target).pathname.split('/').at(-1),
      body: options.body instanceof FormData ? options.body : JSON.parse(options.body) });
    return Response.json({ ok: true });
  };
  const base = 'https://downloader.example/toman';
  const request = (body, cookie) => new Request(base, { ...(body ? { method: 'POST', body } : {}),
    headers: { origin: 'https://downloader.example', ...(cookie ? { cookie } : {}) } });
  const visit = (body, cookie) => handleTomanWeb(request(body, cookie), f.env, owner);
  const signIn = async user => {
    await handleTomanUpdate(f.env, { message: { from: { id: user }, chat: { id: user }, text: '/webcode' } }, owner);
    const code = sent.at(-1).body.reply_markup.inline_keyboard[0][0].copy_text.text;
    const login = new URLSearchParams({ op: 'login', code });
    const response = await visit(login);
    assert.equal(response.status, 303);
    assert.equal((await visit(login)).status, 400);
    return response.headers.get('set-cookie').split(';')[0];
  };
  try {
    const signInPage = await visit();
    assert.equal(signInPage.headers.get('referrer-policy'), 'same-origin');
    assert.doesNotMatch(await signInPage.text(), /1111222233334444/);
    const cookie = await signIn(42);
    assert.match(await (await visit(undefined, cookie)).text(), /1111222233334444/);
    const form = new FormData();
    form.set('op', 'receipt'); form.set('kind', 'plan');
    form.set('receipt', new Blob(['%PDF-fixture receipt'], { type: 'application/pdf' }), 'receipt.pdf');
    const crossOrigin = new Request(base, { method: 'POST', body: form, headers: { cookie, origin: 'https://elsewhere.example' } });
    assert.equal((await handleTomanWeb(crossOrigin, f.env, owner)).status, 403);
    assert.equal((await visit(form, cookie)).status, 303);
    assert.equal((await f.action({ op: 'account' })).seconds, 0);
    const adminFiles = sent.filter(call => call.method === 'sendDocument');
    assert.deepEqual(adminFiles.map(call => call.body.get('chat_id')), [String(owner)]);
    const action = JSON.parse(adminFiles[0].body.get('reply_markup')).inline_keyboard[0][0].callback_data;
    const approve = actor => handleTomanUpdate(f.env, { callback_query: {
      id: 'check', from: { id: actor }, data: action, message: { message_id: 8, chat: { id: owner } },
    } }, owner);
    await approve(otherAdmin);
    assert.equal((await f.action({ op: 'account' })).seconds, 0);
    await approve(owner); await approve(owner);
    assert.equal((await f.action({ op: 'account' })).seconds, 3600);
    assert.equal((await f.action(hold(5, 'bytes', 2_000_000_000))).unlimited, true);
    const otherCookie = await signIn(43);
    assert.equal((await visit(form, otherCookie)).status, 409);
    assert.equal(sent.filter(call => call.method === 'sendDocument').length, 1);
  } finally { globalThis.fetch = originalFetch; f.close(); }
});
