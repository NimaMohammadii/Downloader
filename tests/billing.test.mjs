import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({ stdin: { contents: 'export * from "./src/billing"; export * from "./src/billing-store"; export { setFixtureLanguage } from "./localization";',
  resolveDir: process.cwd(), loader: 'ts' }, platform: 'node', bundle: true, format: 'esm', write: false,
  plugins: [{ name: 'fixed-user-language', setup(plugin) {
    plugin.onResolve({ filter: /^\.\/localization$/ }, args => ({ path: args.path, namespace: 'stub' }));
    plugin.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'let language="fa"; export const setFixtureLanguage=value=>{language=value}; export const currentLanguage=()=>language; export const userLanguage=async()=>"fa"; export const isLanguage=v=>["fa","en","ru"].includes(v);' }));
  } }] });
const { blockUnpaidDownload, checkWebAccess, billingStore, handleBillingUpdate, sendWithinAllowance, billingNotice, finishUsage, reviewTomanReceipt, setFixtureLanguage } =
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
  return { env, dbs, action: async (body, id = 42) =>
    (await env.ADMIN_STATS.getByName(`billing:${id}`).fetch('https://billing/billing', {
      method: 'POST', body: JSON.stringify(body),
    })).json(), close: () => { for (const db of dbs.values()) db.close(); } };
}
const key = (n) => n.toString(16).padStart(32, '0');
const hold = (id, kind, amount) => ({ op: 'hold', id: key(id), kind, amount });

test('no free downloads, including after midnight and after expiry', async () => {
  const f = fixture(), clock = Date.now;
  let now = Date.parse('2026-12-03T20:29:00Z');
  Date.now = () => now;
  try {
    assert.equal((await f.action(hold(1, 'bytes', 1))).ok, false);
    now += 60_000;
    assert.equal((await f.action(hold(2, 'bytes', 1))).ok, false);
    await f.action({op:'order', kind:'plan', id:key(3)});
    await f.action({op:'paid', stars:150, charge:'paid', id:key(3)});
    assert.equal((await f.action(hold(4, 'bytes', 1))).unlimited, true);
    now += 30 * 86400_000;
    assert.equal((await f.action(hold(5, 'bytes', 1))).ok, false);
  } finally { Date.now = clock; f.close(); }
});

test('Persian bank transfers use a copy button, send the receipt only to the owner, and grant the purchase once', async () => {
  const f = fixture(), sent = [];
  const fetch = globalThis.fetch;
  f.env.TOMAN_CARD_NUMBER = '0000000000000000';
  let failReceipt = true;
  let nextMessageId = 100;
  globalThis.fetch = async (target, options) => {
    const method = new URL(target).pathname.split('/').at(-1);
    sent.push({ method, body: JSON.parse(options.body) });
    if (method === 'sendPhoto' && failReceipt) {
      failReceipt = false;
      return Response.json({ ok: false }, { status: 429 });
    }
    return Response.json({ ok: true, result: method === 'createInvoiceLink' ? 'https://t.me/$test' :
      method === 'sendMessage' ? { message_id: ++nextMessageId } : true });
  };
  const command = (user = 42) => handleBillingUpdate(f.env, { message: { from: { id: user }, chat: { id: user }, text: '/buy' } }, 900);
  const click = (data, user = 42) => handleBillingUpdate(f.env, { callback_query: {
    id: 'click', from: { id: user }, data, message: { message_id: 8, chat: { id: user } },
  } }, 900);
  const submit = (user = 42, uniqueId = 'stable-id') => handleBillingUpdate(f.env, { message: { from: { id: user }, chat: { id: user },
    photo: [{ file_id: 'photo-id', file_unique_id: uniqueId }] } }, 900);
  try {
    setFixtureLanguage('en');
    await command();
    assert.ok(!JSON.stringify(sent.at(-1)).includes('billing:bank'));
    await click('billing:bank:plan:1');
    assert.equal((await f.action({ op: 'toman-current' })), null);
    setFixtureLanguage('fa');
    await command();
    assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[1][0].callback_data, 'billing:bank:plan:1');
    await click('billing:bank:plan:1');
    assert.equal(sent.at(-1).method, 'editMessageText');
    assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[0][0].copy_text.text, f.env.TOMAN_CARD_NUMBER);
    assert.match(sent.at(-1).body.text, /۴۰۰٬۰۰۰ تومان/);
    assert.match(sent.at(-1).body.text, /بعد از تأیید، اشتراکت فعال می‌شه/);
    assert.doesNotMatch(sent.at(-1).body.text, /ادمین|\./);
    const bankMenu = sent.at(-1).body;
    assert.deepEqual(bankMenu.entities.filter(entity => entity.type === 'bold').map(entity => bankMenu.text.slice(entity.offset, entity.offset + entity.length)),
      ['💳 کارت‌به‌کارت', 'مبلغ واریز', 'شماره کارت']);
    assert.deepEqual(bankMenu.entities.filter(entity => entity.type === 'custom_emoji').map(entity => entity.custom_emoji_id),
      ['5472250091332993630', '5431505596316665041', '5224257782013769471',
       '5445353829304387411', '5444856076954520455', '5386367538735104399']);
    assert.equal(bankMenu.reply_markup.inline_keyboard[0][0].icon_custom_emoji_id, '5445353829304387411');
    await submit();
    assert.match(sent.at(-1).body.text, /دوباره بفرست/);
    await submit();
    assert.match(sent.at(-1).body.text, /منتظر تأییده/);
    const pendingId = nextMessageId;
    assert.doesNotMatch(sent.at(-1).body.text, /ادمین|\./);
    const review = sent.findLast(call => call.method === 'sendPhoto');
    assert.equal(review.body.chat_id, 900);
    assert.equal(review.body.photo, 'photo-id');
    const [approve] = review.body.reply_markup.inline_keyboard[0];
    assert.equal((await f.action({ op: 'account' })).seconds, 0);
    const decide = (id, data = approve.callback_data) => reviewTomanReceipt(f.env, { id: 'check', from: { id }, data,
      message: { message_id: 7, chat: { id } } }, 900);
    await decide(901);
    assert.equal((await f.action({ op: 'account' })).seconds, 0);
    assert.ok(!sent.some(call => call.method === 'deleteMessage'));
    await decide(900);
    await decide(900);
    assert.deepEqual(sent.filter(call => call.method === 'deleteMessage').map(call => call.body),
      [{ chat_id: 42, message_id: pendingId }]);
    const approved = sent.findLast(call => call.method === 'sendMessage');
    assert.ok(approved.body.entities.some(entity => entity.custom_emoji_id === '5352871660024246779'));
    assert.equal((await f.action({ op: 'account' })).seconds, 3600);
    await click('billing:hours:1');
    const plus = sent.at(-1).body.reply_markup.inline_keyboard[0][2];
    await click(plus.callback_data);
    const buttons = sent.at(-1).body.reply_markup.inline_keyboard.flat();
    const bankHours = buttons.find(button => button.callback_data === 'billing:bank:hours:2');
    assert.match(bankHours.text, /۲۶۵٬۰۰۰ تومان/);
    assert.ok(buttons.some(button => button.callback_data === 'billing:add:2'));
    await click(bankHours.callback_data);
    assert.match(sent.at(-1).body.text, /۲۶۵٬۰۰۰ تومان/);
    assert.match(sent.at(-1).body.text, /بعد از تأیید، زمان زیرنویس به حسابت اضافه می‌شه/);
    await submit(42, 'new-subtitle-receipt');
    assert.equal((await f.action({ op: 'account' })).seconds, 3600);
    const subtitleApproval = sent.findLast(call => call.method === 'sendPhoto').body.reply_markup.inline_keyboard[0][0];
    await decide(900, subtitleApproval.callback_data);
    assert.equal((await f.action({ op: 'account' })).seconds, 10_800);
    await click('billing:bank:plan:1', 43);
    await submit(43);
    assert.match(sent.at(-1).body.text, /قبلاً ثبت شده/);
    assert.equal(sent.filter(call => call.method === 'sendPhoto').length, 3);
  } finally { setFixtureLanguage('fa'); globalThis.fetch = fetch; f.close(); }
});

test('Stars invoices grant only the buyer one plan hour and exact extra hours, once per charge', async () => {
  const f = fixture(), sent = [];
  const fetch = globalThis.fetch;
  globalThis.fetch = async (target, options) => {
    const method = new URL(target).pathname.split('/').at(-1);
    sent.push({ method, body: JSON.parse(options.body) });
    return Response.json({ ok: true, result: method === 'createInvoiceLink' ? 'https://t.me/$test' : { message_id: 7 } });
  };
  const click = (data) => handleBillingUpdate(f.env, { callback_query: {
    id: 'click', from: { id: 42 }, data, message: { message_id: 6, chat: { id: 42 } },
  } }, 900);
  const payment = (terms, actor, charge) => handleBillingUpdate(f.env, { message: {
    from: { id: actor }, chat: { id: actor }, successful_payment: { ...terms, telegram_payment_charge_id: charge },
  } }, 900);
  try {
    await click('billing:plan');
    const plan = sent.findLast(call => call.method === 'createInvoiceLink').body;
    assert.equal(plan.prices[0].amount, 150);
    assert.equal(sent.at(-1).method, 'editMessageText');
    assert.equal(sent.at(-1).body.message_id, 6);
    assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[0][0].url, 'https://t.me/$test');
    const terms = { currency: 'XTR', total_amount: 150, invoice_payload: plan.payload };
    const checkout = (from, total_amount) => handleBillingUpdate(f.env, {
      pre_checkout_query: { ...terms, id: 'pre', from: { id: from }, total_amount },
    }, 900);
    await checkout(43, 150);
    assert.equal(sent.at(-1).body.ok, false);
    await checkout(42, 50);
    assert.equal(sent.at(-1).body.ok, false);
    await checkout(42, 150);
    assert.equal(sent.at(-1).body.ok, true);
    assert.equal(await payment(terms, 43, 'other-charge'), null);
    await payment(terms, 42, 'plan-charge');
    await payment(terms, 42, 'plan-charge');
    assert.equal((await f.action({ op: 'account' })).seconds, 3600);
    assert.equal((await f.action(hold(2, 'bytes', 2_000_000_000))).unlimited, true);
    await click('billing:account');
    assert.match(sent.at(-1).body.text, /حجم دانلودت نامحدوده/);
    assert.match(sent.at(-1).body.text, /۱ ساعت/);
    await click('billing:hours:2');
    assert.ok(sent.at(-1).body.reply_markup.inline_keyboard[0].some(button => button.callback_data === 'billing:hours:3'));
    await click('billing:add:2');
    const extra = sent.findLast(call => call.method === 'createInvoiceLink').body;
    assert.equal(extra.prices[0].amount, 70);
    assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[1][0].callback_data, 'billing:hours:2');
    await payment({ currency: 'XTR', total_amount: 70, invoice_payload: extra.payload }, 42, 'extra-charge');
    assert.equal((await f.action(hold(3, 'seconds', 600))).ok, true);
    await f.action({ op: 'release', id: key(3) });
    assert.equal((await f.action(hold(4, 'seconds', 121))).ok, true);
    assert.equal((await f.action({ op: 'use', id: key(4) })).seconds, 10_679);
    assert.equal((await f.action({ op: 'use', id: key(4) })).changed, false);
    await f.action({ op: 'refund', id: extra.payload.split(':').at(-1), charge: 'extra-charge', stars: 70 });
    assert.equal((await f.action({ op: 'account' })).seconds, 3_479);
    await f.action({ op: 'account' }, 43);
    f.dbs.get('billing:43').prepare("INSERT INTO billing_purchases(id,kind,hours,stars,created) VALUES (?,'plan',1,47,?)")
      .run(key(47), Date.now());
    assert.equal((await f.action({op:'checkout',id:key(47),stars:47},43)).ok,false);
    const oldInvoice = { currency: 'XTR', total_amount: 47, invoice_payload: 'bd1:43:' + key(47) };
    await payment(oldInvoice, 43, 'old-price-charge');
    assert.equal((await f.action({ op: 'account' }, 43)).seconds, 3600);
  } finally { globalThis.fetch = fetch; f.close(); }
});

test('cached sends require an active subscription even for tiny files', async () => {
  const f = fixture(), original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ok:true,result:true});
  try {
    const update = {message:{from:{id:42},chat:{id:42}}};
    assert.equal((await blockUnpaidDownload(f.env,update)).status,200);
    const send = callback => sendWithinAllowance(f.env, 42, 1, callback, v => v.size);
    await assert.rejects(send(() => assert.fail('inactive delivery')), /BILLING_DOWNLOAD_ALLOWANCE/);
    await f.action({op:'order', kind:'plan', id:key(4)});
    await f.action({op:'paid', stars:150, charge:'paid', id:key(4)});
    assert.equal(await blockUnpaidDownload(f.env,update),null);
    await assert.rejects(send(async () => { throw new Error('test delivery failed'); }), /test delivery failed/);
    assert.deepEqual(await send(async () => ({size:1})), {size:1});
  } finally { globalThis.fetch = original; f.close(); }
});

test('a receipt submitted before checkout closed can still be approved once by the owner', async () => {
  const f = fixture();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ ok: true });
  const owner = 900, otherAdmin = 901;
  try {
    await f.action({ op: 'account' });
    const db = f.dbs.get('billing:42');
    db.exec(`CREATE TABLE toman_receipts (
      id TEXT PRIMARY KEY, kind TEXT, hours INTEGER, amount INTEGER,
      digest TEXT, status TEXT, created INTEGER
    );`);
    db.prepare("INSERT INTO toman_receipts VALUES (?, 'plan', 1, 180000, 'fixture', 'pending', ?)").run(key(30), Date.now());
    const approve = actor => reviewTomanReceipt(f.env, { id: 'check', from: { id: actor }, data: 'tm:a:42:' + key(30),
      message: { message_id: 8, chat: { id: owner } },
    }, owner);
    await approve(otherAdmin);
    assert.equal((await f.action({ op: 'account' })).seconds, 0);
    await approve(owner); await approve(owner);
    assert.equal((await f.action({ op: 'account' })).seconds, 3600);
  } finally { globalThis.fetch = originalFetch; f.close(); }
});

test('web access requires a one-use login link and ends on refund', async () => {
  const f = fixture();
  const request = (path, cookie='') => checkWebAccess(new Request('https://test/web/'+path,{headers:{cookie}}), f.env);
  try {
    for (const path of ['api/metadata','api/start','api/watch','file','stream','subtitle'])
      assert.equal((await request(path)).status,403);
    const link = {op:'web-link', id:key(7)};
    assert.equal((await f.action(link)).ok,false);
    await f.action({op:'order', kind:'plan', id:key(4)});
    await f.action({op:'paid', stars:150, charge:'paid', id:key(4)});
    assert.equal((await f.action(link)).ok,true);
    const path = 'login?access=42.'+key(7);
    const login = await request(path);
    assert.equal(login.status,303);
    assert.equal((await request(path)).status,403);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    assert.equal(await request('stream', cookie),null);
    await f.action({op:'refund',charge:'paid'});
    assert.equal((await request('stream',cookie)).status,403);
  } finally { f.close(); }
});

test('purchase and account commands open private menus, while navigation edits the same message', async () => {
  const f = fixture(), sent = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (target, options) => {
    const method = new URL(target).pathname.split('/').at(-1);
    sent.push({ method, body: JSON.parse(options.body) });
    return Response.json({ ok: true, result: method === 'getMe' ? { username: 'testbot' } : 'https://t.me/$test' });
  };
  const command = (text, chat = 42) => handleBillingUpdate(f.env, { message: { from: { id: 42 }, chat: { id: chat }, text } }, 900);
  const click = data => handleBillingUpdate(f.env, { callback_query: {
    id: 'click', from: { id: 42 }, data, message: { message_id: 8, chat: { id: 42 } },
  } }, 900);
  try {
    await billingNotice(f.env, 42, 'fa', 'quota');
    assert.match(sent.at(-1).body.text, /اشتراک فعال/);
    assert.deepEqual(sent.at(-1).body.reply_markup.inline_keyboard.map(row => row.map(b => b.callback_data)), [['billing:plan']]);
    await billingNotice(f.env, 42, 'en', 'noTime');
    assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data, 'billing:hours:1');
    await billingNotice(f.env, 42, 'en', 'quota', -100);
    assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[0][0].url, 'https://t.me/testbot?start=buy');
    sent.length = 0;
    await command('/account@testbot', -100);
    assert.equal(sent.length, 0);
    await command('/account@testbot');
    assert.equal(sent.at(-1).method, 'sendMessage');
    assert.match(sent.at(-1).body.text, /اشتراک فعال/);
    assert.match(sent.at(-1).body.text, /۰ ثانیه/);
    assert.equal(sent.at(-1).body.entities[0].type, 'bold');
    await click('billing:plan');
    assert.equal(sent.at(-1).method, 'editMessageText');
    assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[1][0].callback_data, 'billing:account');
    await click('billing:account');
    assert.equal(sent.at(-1).method, 'editMessageText');
    assert.equal(sent.at(-1).body.message_id, 8);
    assert.equal(sent.filter(call => call.method === 'sendMessage').length, 1);
    for (const text of ['/buy', '/start buy']) {
      await command(text);
      assert.equal(sent.at(-2).method, 'createInvoiceLink');
      assert.equal(sent.at(-1).method, 'sendMessage');
      assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[0][0].url, 'https://t.me/$test');
    }
  } finally { globalThis.fetch = originalFetch; f.close(); }
});
