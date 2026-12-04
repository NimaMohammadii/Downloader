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
const { billingStore, handleBillingUpdate, sendWithinAllowance, billingNotice, finishUsage, reviewTomanReceipt, setFixtureLanguage } =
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
    assert.match(sent.at(-1).body.text, /۱۸۰٬۰۰۰ تومان/);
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
    assert.equal(plan.prices[0].amount, 50);
    assert.equal(sent.at(-1).method, 'editMessageText');
    assert.equal(sent.at(-1).body.message_id, 6);
    assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[0][0].url, 'https://t.me/$test');
    const terms = { currency: 'XTR', total_amount: 50, invoice_payload: plan.payload };
    const checkout = (from, total_amount) => handleBillingUpdate(f.env, {
      pre_checkout_query: { ...terms, id: 'pre', from: { id: from }, total_amount },
    }, 900);
    await checkout(43, 50);
    assert.equal(sent.at(-1).body.ok, false);
    await checkout(42, 47);
    assert.equal(sent.at(-1).body.ok, false);
    await checkout(42, 50);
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
    const oldInvoice = { currency: 'XTR', total_amount: 47, invoice_payload: 'bd1:43:' + key(47) };
    await payment(oldInvoice, 43, 'old-price-charge');
    assert.equal((await f.action({ op: 'account' }, 43)).seconds, 3600);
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

test('spending the last bytes sends one purchase prompt, while a reservation alone does not', async () => {
  const f = fixture(), sent = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_target, options) => {
    sent.push(JSON.parse(options.body));
    return Response.json({ ok: true });
  };
  try {
    const notice = { language: 'fa', chatId: 42 };
    const a = await f.action(hold(1, 'bytes', 200_000_000));
    const b = await f.action(hold(2, 'bytes', 100_000_000));
    await finishUsage(f.env, 42, a.id, 'use', 200_000_000, notice);
    assert.equal(sent.length, 0);
    await finishUsage(f.env, 42, b.id, 'use', 100_000_000, notice);
    await finishUsage(f.env, 42, b.id, 'use', 100_000_000, notice);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /حجم رایگان امروزت تموم شد/);
    assert.equal(sent[0].reply_markup.inline_keyboard[0][0].callback_data, 'billing:plan');
    await assert.rejects(sendWithinAllowance(f.env, 42, 1, () => assert.fail('quota must block delivery'), () => 1));
    assert.equal(sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data, 'billing:plan');
  } finally { globalThis.fetch = originalFetch; f.close(); }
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
    assert.match(sent.at(-1).body.text, /۳۰۰ مگ دانلود رایگان/);
    assert.deepEqual(sent.at(-1).body.reply_markup.inline_keyboard.map(row => row.map(b => b.callback_data)), [['billing:plan']]);
    await billingNotice(f.env, 42, 'en', 'noTime');
    assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data, 'billing:hours:1');
    await billingNotice(f.env, 42, 'en', 'exhausted', -100);
    assert.equal(sent.at(-1).body.reply_markup.inline_keyboard[0][0].url, 'https://t.me/testbot?start=buy');
    sent.length = 0;
    await command('/account@testbot', -100);
    assert.equal(sent.length, 0);
    await command('/account@testbot');
    assert.equal(sent.at(-1).method, 'sendMessage');
    assert.match(sent.at(-1).body.text, /۳۰۰ مگ/);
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
