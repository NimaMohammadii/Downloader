import { currentLanguage, userLanguage, type Language } from "./localization";
import { MAX_EXTRA_HOURS, MAX_TOMAN_HOURS, PLAN_STARS, PLAN_TOMAN,
  SUBTITLE_HOUR_STARS, SUBTITLE_HOUR_TOMAN, type BillingAccount } from "./billing-store";

type BillingEnv = { BILLING_ENABLED?: string; TOMAN_CARD_NUMBER?: string; BOT_TOKEN: string; ADMIN_STATS?: {
  getByName(name: string): { fetch(input: string, init?: RequestInit): Promise<Response> };
} };
type Payment = { currency?: string; total_amount?: number; invoice_payload?: string; telegram_payment_charge_id?: string };
type ReceiptFile = { file_id: string; file_unique_id: string; mime_type?: string };
type Update = { message?: { from?: { id: number }; chat: { id: number; type?: string }; text?: string;
  successful_payment?: Payment; refunded_payment?: Payment; photo?: ReceiptFile[]; document?: ReceiptFile };
  pre_checkout_query?: Payment & { id: string; from: { id: number } };
  callback_query?: { id: string; from: { id: number }; data?: string; message?: { message_id: number; chat: { id: number } } };
};
type BillingReply = { ok: boolean; id?: string; unlimited?: boolean; changed?: boolean; stars?: number; seconds?: number;
  amount?: number; pending?: boolean; kind?: "plan" | "hours"; hours?: number; messageIds?: number[] };
type TomanOrder = { id: string; kind: "plan" | "hours"; hours: number; amount: number };
type MenuButton = { text: string; callback_data?: string; url?: string; copy_text?: { text: string } };
type Action = { op: string; [key: string]: unknown };
const messages = {
  fa: {
    pro: "اشتراک نامحدود", subtitle: "زمان زیرنویسی که برات مونده",
    account: "حساب من", back: "‹ برگشت", unlimited: "حجم دانلودت نامحدوده",
    buy: "اشتراک نامحدود بگیر", extra: "زمان زیرنویس اضافه کن", pay: "پرداخت با استارز",
    support: "کمک برای پرداخت", paid: "✔️ پرداختت انجام شد و خریدت رو ثبت کردم",
    stale: "این پرداخت دیگه معتبر نیست\nیه پرداخت تازه شروع کن",
    down: "یه مشکلی پیش اومد\nچند لحظه دیگه دوباره امتحان کن",
    quota: "برای دانلود باید اشتراک فعال داشته باشی.",
    privateBuy: "برای خرید، توی چت خصوصی ربات /buy رو بفرست",
    needPlan: "اگه می‌خوای روی ویدیو زیرنویس بذاری، اول اشتراک رو فعال کن",
    noTime: "زمان زیرنویست برای این ویدیو کمه\nاز دکمهٔ پایین می‌تونی زمان اضافه بگیری",
    planDesc: "۳۰ روز دانلود بدون سقف حجمی روزانه\nدانلود از Pornhub\n۱ ساعت زیرنویس هوش مصنوعی",
    chooseHours: "با + و − تعداد ساعت‌ها رو انتخاب کن",
    extraDesc: "زمان زیرنویست با اشتراک فعال قابل استفاده‌ست",
    hours: "ساعت زیرنویس", forwarded: "پیامت رو برای پشتیبانی فرستادم",
    help: "اگه پرداختت مشکلی داشت، /paysupport رو با توضیحت توی یه پیام بفرست",
    receiptApproved: "✔️ رسیدت تأیید شد و خریدت رو فعال کردم",
    receiptRejected: "رسیدت تأیید نشد\nاگه پول رو واریز کردی، از /paysupport پیگیری کن",
    receiptReviewed: "این رسید قبلاً بررسی شده",
    receiptOwner: "فقط ادمین اصلی می‌تونه رسید رو بررسی کنه",
  },
  en: {
    pro: "Unlimited plan", subtitle: "Subtitle time you’ve got left",
    account: "My account", back: "‹ Back", unlimited: "Your downloads are unlimited",
    buy: "Get unlimited", extra: "Add subtitle time", pay: "Pay with Stars",
    support: "Payment help", paid: "✔️ Payment went through\nI’ve recorded your purchase",
    stale: "This payment link has expired\nStart a fresh payment",
    down: "Something went wrong\nGive it another try in a moment",
    quota: "An active subscription is required to download.",
    privateBuy: "To subscribe, send /buy in a private chat with the bot",
    needPlan: "Get a subscription first to add AI subtitles to your videos",
    noTime: "You’re a little short on subtitle time for this video\nTap below to add more",
    planDesc: "30 days of downloads with no daily data limit\nPornhub downloads\n1 hour of AI subtitles",
    chooseHours: "Use + and − to pick how many hours you want",
    extraDesc: "Use your subtitle time with an active subscription",
    hours: "subtitle hours", forwarded: "I sent your message to support",
    help: "Need a hand with a payment? Send /paysupport and tell us what happened in the same message",
    receiptApproved: "✔️ Your receipt was approved and your purchase is active",
    receiptRejected: "Your receipt wasn’t approved\nIf you sent the transfer, reach out with /paysupport",
    receiptReviewed: "This receipt has already been checked",
    receiptOwner: "Only the bot owner can check receipts",
  },
  ru: {
    pro: "Безлимит", subtitle: "Осталось времени для субтитров",
    account: "Мой аккаунт", back: "‹ Назад", unlimited: "Скачивай без лимита",
    buy: "Подключить безлимит", extra: "Добавить время для субтитров", pay: "Оплатить звёздами",
    support: "Помощь с оплатой", paid: "✔️ Оплата прошла\nПокупка записана",
    stale: "Срок оплаты истёк\nПопробуй начать оплату заново",
    down: "Что-то пошло не так\nПопробуй ещё раз чуть позже",
    quota: "Для скачивания нужна активная подписка.",
    privateBuy: "Чтобы подключить подписку, отправь /buy в личном чате с ботом",
    needPlan: "Чтобы добавить ИИ-субтитры к видео, сначала подключи подписку",
    noTime: "Для этого видео не хватает времени субтитров\nНажми кнопку ниже, чтобы добавить время",
    planDesc: "30 дней загрузок без суточного лимита\nЗагрузки с Pornhub\n1 час ИИ-субтитров",
    chooseHours: "Выбери количество часов кнопками + и −",
    extraDesc: "Время для субтитров доступно с активной подпиской",
    hours: "ч субтитров", forwarded: "Я передал твоё сообщение в поддержку",
    help: "Нужна помощь с оплатой? Отправь /paysupport и расскажи, что случилось, в одном сообщении",
    receiptApproved: "✔️ Чек подтверждён, покупка уже активна",
    receiptRejected: "Чек не подтвердили\nЕсли перевод уже отправлен, напиши через /paysupport",
    receiptReviewed: "Этот чек уже проверили",
    receiptOwner: "Проверять чеки может только владелец бота",
  },
} as const;
const purchaseButton = (language: Language, extra: boolean) => ({ inline_keyboard: [[extra
  ? { text: messages[language].extra, callback_data: "billing:hours:1" }
  : { text: `${messages[language].buy} · ⭐ ${PLAN_STARS}`, callback_data: "billing:plan" }]] });
export const billingEnabled = (env: { BILLING_ENABLED?: string }) => env.BILLING_ENABLED === "1";
const newId = () => crypto.randomUUID().replace(/-/g, "");
const paymentEmoji: Record<string, string> = {
  "👑": "5431505596316665041", "💳": "5472250091332993630", "🧾": "5444856076954520455",
  "⌛": "5386367538735104399", "💰": "5224257782013769471", "⏱": "5382194935057372936",
  "✔": "5352871660024246779", "🔢": "5445353829304387411",
};
const paymentEmojiPattern = /(?:👑|💳|🧾|⌛|💰|⏱|✔|🔢)\uFE0F?/gu;

export async function billingAction<T>(env: BillingEnv, userId: number, action: Action): Promise<T> {
  if (!env.ADMIN_STATS || !Number.isSafeInteger(userId) || userId < 1) throw new Error("BILLING_UNAVAILABLE");
  const response = await env.ADMIN_STATS.getByName(`billing:${userId}`).fetch("https://billing/billing", {
    method: "POST", body: JSON.stringify(action),
  });
  if (!response.ok) throw new Error("BILLING_UNAVAILABLE");
  return response.json();
}

async function telegram<T>(env: BillingEnv, method: string, payload: Record<string, unknown>): Promise<T> {
  if (/^(sendMessage|editMessageText|sendPhoto|sendDocument)$/.test(method)) {
    const field = typeof payload.caption === "string" ? "caption" : "text";
    const entityField = field === "caption" ? "caption_entities" : "entities";
    const text = payload[field];
    if (typeof text === "string") {
      const custom = [...text.matchAll(paymentEmojiPattern)].map(match => ({
        type: "custom_emoji", offset: match.index, length: match[0].length, custom_emoji_id: paymentEmoji[match[0].replace(/\uFE0F/g, "")],
      }));
      if (custom.length) payload = { ...payload, [entityField]: [...(Array.isArray(payload[entityField]) ? payload[entityField] : []), ...custom]
        .sort((a, b) => a.offset - b.offset) };
    }
    const markup = payload.reply_markup as { inline_keyboard?: MenuButton[][] } | undefined;
    if (markup?.inline_keyboard) payload = { ...payload, reply_markup: { inline_keyboard: markup.inline_keyboard.map(row => row.map(button => {
      const icon = [...button.text.matchAll(paymentEmojiPattern)][0];
      return icon?.index === 0 ? { ...button, text: button.text.slice(icon[0].length).trimStart(),
        icon_custom_emoji_id: paymentEmoji[icon[0].replace(/\uFE0F/g, "")] } : button;
    })) } };
  }
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    signal: AbortSignal.timeout(6000),
  });
  const result = await response.json() as { ok?: boolean; result: T; description?: string };
  if (method === "editMessageText" && result.description?.includes("message is not modified")) return result.result;
  if (!response.ok || !result.ok) throw new Error("BILLING_TELEGRAM_UNAVAILABLE");
  return result.result;
}

const tomanText = (amount: number) => `${new Intl.NumberFormat("fa").format(amount)} تومان`;
const tomanPending = "⌛ رسیدت منتظر تأییده\nنتیجه رو همین‌جا بهت خبر می‌دم";
const paymentHeading = (text: string) => ({ type: "bold", offset: 0, length: text.split("\n", 1)[0].length });

async function submitTelegramReceipt(env: BillingEnv, user: number, owner: number, order: TomanOrder,
  file: ReceiptFile, photo: boolean): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(file.file_unique_id));
  const digest = [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const claim = await env.ADMIN_STATS?.getByName("toman-receipt-digests").fetch("https://billing/billing", {
    method: "POST", body: JSON.stringify({ op: "toman-claim-digest", digest, userId: user }),
  });
  if (!claim?.ok) throw new Error("BILLING_UNAVAILABLE");
  if (!(await claim.json() as BillingReply).ok) return "🧾 این رسید قبلاً ثبت شده\nاگه فکر می‌کنی اشتباهی شده، /paysupport رو بزن";
  const submitted = await billingAction<BillingReply>(env, user, { op: "toman-submit", id: order.id, digest });
  if (!submitted.ok) return submitted.pending ? tomanPending : "🧾 این رسید یا سفارش قبلاً ثبت شده\nبرای پیگیری /paysupport رو بزن";
  const product = order.kind === "plan" ? "اشتراک نامحدود ۳۰روزه" : `${order.hours} ساعت زیرنویس`;
  try {
    await telegram(env, photo ? "sendPhoto" : "sendDocument", {
      chat_id: owner, [photo ? "photo" : "document"]: file.file_id, protect_content: true,
      caption: `🧾 رسید کارت‌به‌کارت Downloader\nکاربر · ${user}\n${product} · ${tomanText(order.amount)}\nقبل از تأیید، واریز رو با گردش حساب تطبیق بده`,
      reply_markup: { inline_keyboard: [[{ text: "✔️ تأیید پرداخت", callback_data: `tm:a:${user}:${order.id}` },
        { text: "رد رسید", callback_data: `tm:r:${user}:${order.id}` }]] },
    });
  } catch {
    await billingAction(env, user, { op: "toman-failed", id: order.id });
    return "🧾 رسیدت ثبت نشد\nلطفاً همین رسید رو دوباره بفرست";
  }
  await billingAction(env, user, { op: "toman-delivered", id: order.id });
  return tomanPending;
}

function subtitleTime(seconds: number, language: Language): string {
  const units = { hour: Math.floor(seconds / 3600), minute: Math.floor(seconds / 60) % 60, second: seconds % 60 } as const;
  const parts = (Object.keys(units) as (keyof typeof units)[]).filter(unit => units[unit] || (unit === "second" && !seconds));
  return new Intl.ListFormat(language).format(parts.map(unit =>
    new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "long" }).format(units[unit])));
}

function invoiceId(payload: unknown, userId: number): string | undefined {
  const m = /^bd1:([1-9]\d{0,15}):([a-f0-9]{32})$/.exec(typeof payload === "string" ? payload : "");
  return m && Number(m[1]) === userId ? m[2] : undefined;
}

export async function handleBillingUpdate(env: BillingEnv, update: Update, owner: number, origin?: string): Promise<Response | null> {
  const callback = update?.callback_query;
  const message = update?.message;
  const checkout = update?.pre_checkout_query;
  const transfer = message?.successful_payment || message?.refunded_payment;
  const text = message?.text?.trim() || "";
  const command = /^\/(account|buy|paysupport)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i.exec(text);
  const entry = /^\/start(?:@[A-Za-z0-9_]+)?\s+buy$/i.test(text) ? "buy" : command?.[1].toLowerCase();
  let data = callback?.data || "";
  const language = currentLanguage();
  const labels = messages[language];
  const card = language === "fa" && /^\d{16}$/.test(env.TOMAN_CARD_NUMBER || "") ? env.TOMAN_CARD_NUMBER : undefined;
  const photo = message?.photo?.at(-1);
  const receipt = photo || message?.document;
  if (!checkout && !transfer && (!billingEnabled(env) || !entry && !data.startsWith("billing:") && !(card && receipt))) return null;
  const id = checkout?.from.id ?? callback?.from.id ?? message?.from?.id;
  if (id === undefined) return Response.json({ ok: true });
  if (checkout) {
    const orderId = invoiceId(checkout.invoice_payload, id);
    if (!orderId && !String(checkout.invoice_payload || "").startsWith("bd1:")) return null;
    const result = orderId && checkout.currency === "XTR" ? await billingAction<BillingReply>(env, id, {
      op: "checkout", id: orderId, stars: checkout.total_amount,
    }).catch(() => null) : null;
    await telegram(env, "answerPreCheckoutQuery", { pre_checkout_query_id: checkout.id,
      ok: billingEnabled(env) && result?.ok === true, ...(!billingEnabled(env) || !result?.ok ? { error_message: labels.stale } : {}) });
    return Response.json({ ok: true });
  }
  if (transfer) {
    const orderId = invoiceId(transfer.invoice_payload, id);
    if (!orderId || transfer.currency !== "XTR" || message?.chat.id !== id) return null;
    const result = await billingAction<BillingReply>(env, id, {
      op: message.refunded_payment ? "refund" : "paid", id: orderId, stars: transfer.total_amount,
      charge: transfer.telegram_payment_charge_id,
    });
    if (!result.ok) return new Response(null, { status: 503 });
    if (result.changed) await telegram(env, "sendMessage", {
      chat_id: id, text: labels.paid, entities: [paymentHeading(labels.paid)],
    }).catch(() => console.warn("billing receipt notification unavailable"));
    return Response.json({ ok: true });
  }
  const chat = callback?.message?.chat ?? message?.chat;
  if (chat?.id !== id) {
    if (callback) await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return Response.json({ ok: true });
  }
  if (callback) await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
  const back = (target = "billing:account") => ({ text: labels.back, callback_data: target });
  const menu = (text: string, buttons: MenuButton[][], bold: string[] = []) => {
    return telegram(env, callback?.message ? "editMessageText" : "sendMessage", {
      chat_id: id, ...(callback?.message ? { message_id: callback.message.message_id } : {}),
      text, entities: [paymentHeading(text), ...bold.map(label => ({ type: "bold", offset: text.indexOf(label), length: label.length }))],
      reply_markup: { inline_keyboard: buttons },
    });
  };
  try {
    if (card && receipt) {
      const order = await billingAction<TomanOrder | null>(env, id, { op: "toman-current" });
      if (!order) return null;
      const accepted = receipt.file_id && receipt.file_unique_id && (photo || /^(application\/pdf|image\/(jpeg|png|webp))$/.test(receipt.mime_type || ""));
      const reply = accepted ? await submitTelegramReceipt(env, id, owner, order, receipt, Boolean(photo))
        : "🧾 لطفاً عکس رسید یا فایل PDF رو بفرست";
      const notice = await telegram<{ message_id?: number }>(env, "sendMessage", { chat_id: id, text: reply, entities: [paymentHeading(reply)] });
      if (reply === tomanPending && notice?.message_id) {
        const saved = await billingAction<BillingReply>(env, id, { op: "toman-notice", id: order.id, messageId: notice.message_id });
        if (!saved.ok) await telegram(env, "deleteMessage", { chat_id: id, message_id: notice.message_id }).catch(() => {});
      }
      return Response.json({ ok: true });
    }
    const bank = /^billing:bank:(plan|hours):([1-9]\d{0,12})$/.exec(data);
    if (card && bank) {
      const kind = bank[1];
      const hours = Number(bank[2]);
      const order = await billingAction<BillingReply>(env, id, { op: "toman-order", id: newId(), kind, hours });
      const parent = kind === "hours" ? `billing:hours:${hours}` : "billing:plan";
      if (!order.ok) await menu(order.pending ? "🧾 رسید قبلی ثبت شده" : labels.needPlan, [[back(parent)]]);
      else {
        const number = card.match(/.{4}/g)!.join(" ");
        const product = kind === "hours" ? `⏱ ${new Intl.NumberFormat("fa").format(hours)} ساعت زیرنویس` : "👑 اشتراک نامحدود ۳۰روزه";
        const confirmation = kind === "hours" ? "زمان زیرنویس به حسابت اضافه می‌شه" : "اشتراکت فعال می‌شه";
        await menu(`💳 کارت‌به‌کارت\n\n${product}\n💰 مبلغ واریز · ${tomanText(order.amount!)}\n🔢 شماره کارت\n${number}\n\n🧾 بعد از واریز، عکس یا PDF رسید رو همین‌جا بفرست\n⌛ بعد از تأیید، ${confirmation}`,
          [[{ text: "🔢 کپی شماره کارت", copy_text: { text: card } }], [back(`billing:bankback:${order.id}`)]], ["مبلغ واریز", "شماره کارت"]);
      }
      return Response.json({ ok: true });
    }
    const bankBack = /^billing:bankback:([a-f0-9]{32})$/.exec(data);
    if (bankBack) {
      const order = await billingAction<BillingReply>(env, id, { op: "toman-cancel", id: bankBack[1] });
      data = order.kind === "hours" ? `billing:hours:${order.hours}` : "billing:plan";
    }
    if (entry === "account" || data === "billing:account") {
      const account = await billingAction<BillingAccount>(env, id, { op: "account" });
      const active = account.expires > Date.now();
      const usage = active ? labels.unlimited : labels.quota;
      const web: MenuButton[][] = [];
      if (active && origin) {
        const token = newId();
        const link = await billingAction<BillingReply>(env, id, { op: "web-link", id: token });
        if (link.ok) web.push([{ text: { fa: "ورود به وب", en: "Open web player", ru: "Открыть веб-плеер" }[language],
          url: new URL(`/web/login?access=${id}.${token}`, origin).href }]);
      }
      await menu(`${labels.account}\n\n${usage}\n${labels.subtitle} · ${subtitleTime(account.seconds, language)}`, [
        ...purchaseButton(language, false).inline_keyboard,
        ...web,
        ...(active ? purchaseButton(language, true).inline_keyboard : []),
      ]);
    } else if (entry === "paysupport" && command?.[2]?.trim()) {
      await telegram(env, "sendMessage", { chat_id: owner, text: `${labels.support} · ${id}\n${command[2].trim().slice(0, 1000)}` });
      await telegram(env, "sendMessage", { chat_id: id, text: labels.forwarded });
    } else if (entry === "paysupport" || data === "billing:help") {
      await menu(`${labels.support}\n\n${labels.help}`, [[back()]]);
    } else {
      const units = /^billing:(hours|add):([1-9]\d{0,12})$/.exec(data);
      const hours = Number(units?.[2] || 1);
      if ((!units && data !== "billing:plan" && entry !== "buy") || hours > MAX_EXTRA_HOURS) return Response.json({ ok: true });
      if (units?.[1] === "hours") {
        const selected = `${new Intl.NumberFormat(language).format(hours)} ${labels.hours}`;
        await menu(`⏱ ${labels.extra}\n\n${selected}\n${labels.chooseHours}`, [[
          { text: "−", callback_data: `billing:hours:${Math.max(1, hours - 1)}` },
          { text: String(hours), callback_data: `billing:hours:${hours}` },
          { text: "+", callback_data: `billing:hours:${Math.min(MAX_EXTRA_HOURS, hours + 1)}` },
        ], [{ text: `⭐ ${labels.pay} · ${hours * SUBTITLE_HOUR_STARS}`, callback_data: `billing:add:${hours}` }],
        ...(card && hours <= MAX_TOMAN_HOURS
          ? [[{ text: `💳 کارت‌به‌کارت · ${tomanText(hours * SUBTITLE_HOUR_TOMAN)}`, callback_data: `billing:bank:hours:${hours}` }]] : []),
        [back()]], [selected]);
      } else {
        const orderId = newId();
        const kind = units ? "hours" : "plan";
        const order = await billingAction<BillingReply>(env, id, { op: "order", id: orderId, kind, hours });
        if (!order.ok) {
          await menu(`${labels.pro}\n\n${labels.needPlan}`, [...purchaseButton(language, false).inline_keyboard, [back()]]);
        } else {
          const title = kind === "plan" ? labels.pro : `${hours} ${labels.hours}`;
          const description = kind === "plan" ? labels.planDesc : labels.extraDesc;
          const canBankPay = card && kind === "plan";
          const url = await telegram<string>(env, "createInvoiceLink", { title, description,
            payload: `bd1:${id}:${orderId}`, provider_token: "", currency: "XTR",
            prices: [{ label: title, amount: order.stars }],
          }).catch(error => {
            if (!canBankPay) throw error;
            return undefined;
          });
          await menu(`${kind === "plan" ? "👑" : "⏱"} ${title}\n\n${description}`, [
            ...(url ? [[{ text: `⭐ ${labels.pay} · ${order.stars}`, url }]] : []),
            ...(canBankPay
              ? [[{ text: `💳 کارت‌به‌کارت · ${tomanText(PLAN_TOMAN)}`, callback_data: "billing:bank:plan:1" }]] : []),
            [back(kind === "hours" ? `billing:hours:${hours}` : "billing:account")],
          ]);
        }
      }
    }
  } catch {
    await menu(labels.down, [[back()]]).catch(() => {});
  }
  return Response.json({ ok: true });
}

export async function reviewTomanReceipt(env: BillingEnv, callback: NonNullable<Update["callback_query"]>,
  owner: number): Promise<Response | null> {
  const match = /^tm:([ar]):([1-9]\d{0,15}):([a-f0-9]{32})$/.exec(callback.data || "");
  if (!match) return null;
  const labels = messages[currentLanguage()];
  if (callback.from.id !== owner || callback.message?.chat.id !== owner) {
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: labels.receiptOwner, show_alert: true });
    return Response.json({ ok: true });
  }
  const user = Number(match[2]);
  const approve = match[1] === "a";
  const decision = await billingAction<BillingReply>(env, user, { op: approve ? "toman-approve" : "toman-reject", id: match[3] });
  const label = approve ? "receiptApproved" : "receiptRejected";
  await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id,
    text: decision.ok ? labels[label] : labels.receiptReviewed, show_alert: true });
  await telegram(env, "editMessageReplyMarkup", { chat_id: owner, message_id: callback.message.message_id,
    reply_markup: { inline_keyboard: [] } }).catch(() => {});
  if (decision.ok || decision.messageIds?.length) {
    const recipient = messages[await userLanguage(env, user)];
    const final = { chat_id: user, text: recipient[label], entities: [paymentHeading(recipient[label])] };
    const replaced = await Promise.all((decision.messageIds || []).map(async message_id => {
      let edited = false;
      try { await telegram(env, "deleteMessage", { chat_id: user, message_id }); }
      catch {
        edited = await telegram(env, "editMessageText", { ...final, message_id }).then(() => true, () => false);
        if (!edited) return false;
      }
      await billingAction(env, user, { op: "toman-notice-cleared", id: match[3], messageId: message_id }).catch(() => {});
      return edited;
    }));
    if (decision.ok && !replaced.some(Boolean)) await telegram(env, "sendMessage", final).catch(() => {});
  }
  return Response.json({ ok: true });
}

export async function billingNotice(env: BillingEnv, id: number, language: Language,
  issue: "quota" | "needPlan" | "noTime" | "down", chatId = id): Promise<void> {
  const labels = messages[language];
  let text: string = labels[issue];
  let reply_markup;
  if (chatId === id && issue !== "down") reply_markup = purchaseButton(language, issue === "noTime");
  if (chatId !== id && issue === "quota") {
    const bot = await telegram<{ username?: string }>(env, "getMe", {}).catch(() => null);
    if (bot?.username) reply_markup = { inline_keyboard: [[{ text: labels.buy, url: `https://t.me/${bot.username}?start=buy` }]] };
    else text += `\n${labels.privateBuy}`;
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text, ...(reply_markup ? { reply_markup } : {}) });
}

export async function holdUsage(env: BillingEnv, id: number, kind: "bytes" | "seconds", amount: number): Promise<BillingReply> {
  if (!billingEnabled(env)) return { ok: true };
  const reply = await billingAction<BillingReply>(env, id, { op: "hold", id: newId(), kind, amount });
  return reply;
}

export async function finishUsage(env: BillingEnv, id: number, hold: string, op: "use" | "release", amount?: number,
  notice?: { language: Language; chatId: number; subtitle?: boolean }): Promise<void> {
  const result = await billingAction<BillingReply>(env, id, { op, id: hold, amount });
  if (notice?.subtitle && op === "use" && result.changed)
    await telegram(env, "sendMessage", { chat_id: id,
      text: `${messages[notice.language].subtitle} · ${subtitleTime(result.seconds ?? 0, notice.language)}`,
      reply_markup: purchaseButton(notice.language, true),
    }).catch(() => console.warn("subtitle balance notification unavailable"));
}

export class DownloadAllowanceError extends Error {
  constructor() { super("BILLING_DOWNLOAD_ALLOWANCE"); }
}

export async function sendWithinAllowance<T>(
  env: BillingEnv, userId: number, bytes: number | null | undefined, send: () => Promise<T>,
  deliveredBytes: (value: T) => number | null, language: Language = currentLanguage(), chatId = userId,
): Promise<T> {
  if (!billingEnabled(env)) return send();
  const hold = await holdUsage(env, userId, "bytes", bytes || 1);
  if (!hold.ok) {
    await billingNotice(env, userId, language, "quota", chatId).catch(() => {});
    throw new DownloadAllowanceError();
  }
  let result: T;
  try { result = await send(); }
  catch (error) {
    if (hold.id) await finishUsage(env, userId, hold.id, "release").catch(() => {});
    throw error;
  }
  if (hold.id) await finishUsage(env, userId, hold.id, "use", deliveredBytes(result) ?? bytes ?? undefined, { language, chatId })
    .catch(() => console.warn("download allowance settlement unavailable"));
  return result;
}

export async function blockUnpaidDownload(env: BillingEnv, update: Update): Promise<Response | null> {
  if (!billingEnabled(env)) return null;
  const query = update.callback_query;
  const id = query?.from.id ?? update.message?.from?.id;
  const chat = query?.message?.chat.id ?? update.message?.chat.id;
  if (!id || !chat) return Response.json({ ok: true });
  const account = await billingAction<BillingAccount>(env, id, { op: "account" });
  if (account.expires > Date.now()) return null;
  if (query) await telegram(env, "answerCallbackQuery", { callback_query_id: query.id }).catch(() => {});
  await billingNotice(env, id, currentLanguage(), "quota", chat);
  return Response.json({ ok: true });
}

export async function checkWebAccess(request: Request, env: BillingEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/web/")) return null;
  const login = url.pathname === "/web/login" && request.method === "GET";
  const cookie = "__Host-downloader_plan";
  const access = login ? url.searchParams.get("access")
    : request.headers.get("cookie")?.split(";").map(v => v.trim()).find(v => v.startsWith(cookie + "="))?.slice(cookie.length + 1);
  const match = /^([1-9]\d{0,15})\.([a-f0-9]{32})$/.exec(access || "");
  const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
  if (match && Number.isSafeInteger(Number(match[1]))) {
    const result = await billingAction<{ ok: boolean; session?: string }>(env, Number(match[1]),
      { op: login ? "web-login" : "web-check", id: match[2] });
    if (result.ok && !login) return null;
    if (result.ok && result.session) return new Response(null, { status: 303, headers: {
      ...headers, location: "/app", "set-cookie": `${cookie}=${match[1]}.${result.session}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`,
    } });
  }
  const message = "Subscription required. Open /account in the Telegram bot for a new web link or /buy to subscribe.";
  return login ? new Response(message, { status: 403, headers }) : Response.json({ ok: false, message }, { status: 403, headers });
}
