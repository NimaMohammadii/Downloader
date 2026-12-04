import { currentLanguage, userLanguage, type Language } from "./localization";
import { DAILY_DOWNLOAD_BYTES, MAX_EXTRA_HOURS, MAX_TOMAN_HOURS, PLAN_STARS, SUBTITLE_HOUR_STARS, type BillingAccount } from "./billing-store";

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
type BillingReply = { ok: boolean; id?: string; unlimited?: boolean; changed?: boolean; stars?: number; seconds?: number; exhausted?: boolean;
  amount?: number; pending?: boolean; kind?: "plan" | "hours"; hours?: number };
type TomanOrder = { id: string; kind: "plan" | "hours"; hours: number; amount: number };
type MenuButton = { text: string; callback_data?: string; url?: string; copy_text?: { text: string } };
type Action = { op: string; [key: string]: unknown };
const messages = {
  fa: {
    pro: "اشتراک نامحدود", subtitle: "زمان زیرنویسی که برات مونده", left: "حجم رایگان باقی‌مونده",
    account: "حساب من", back: "‹ برگشت", unlimited: "حجم دانلودت نامحدوده", mb: "مگ",
    buy: "اشتراک نامحدود بگیر", extra: "زمان زیرنویس اضافه کن", pay: "پرداخت",
    support: "کمک برای پرداخت", paid: "✅ پرداختت انجام شد و خریدت رو ثبت کردم.",
    stale: "این پرداخت دیگه معتبر نیست. یه پرداخت تازه شروع کن.",
    down: "یه مشکلی پیش اومد. چند لحظه دیگه دوباره امتحان کن.",
    quota: "روزی ۳۰۰ مگ دانلود رایگان داری. این فایل توی حجم باقی‌مونده جا نمی‌شه. می‌تونی فایل کم‌حجم‌تر بگیری یا اشتراک نامحدود فعال کنی.",
    exhausted: "حجم رایگان امروزت تموم شد. اگه می‌خوای همین حالا به دانلود ادامه بدی، می‌تونی اشتراک نامحدود بگیری.",
    privateBuy: "برای خرید، توی چت خصوصی ربات /buy رو بفرست.",
    adult: "برای دانلود از Pornhub می‌تونی اشتراک نامحدود بگیری.",
    needPlan: "اگه می‌خوای روی ویدیو زیرنویس بذاری، اول اشتراک رو فعال کن.",
    noTime: "زمان زیرنویست برای این ویدیو کمه. از دکمهٔ پایین می‌تونی زمان اضافه بگیری.",
    planDesc: "تا ۳۰ روز بدون سقف حجمی روزانه دانلود کن. دانلود از Pornhub و یک ساعت زیرنویس هوش مصنوعی هم همراه اشتراکته.",
    extraDesc: "با + و − تعداد ساعت‌ها رو انتخاب کن. این زمان با اشتراک فعال قابل استفاده‌ست.",
    hours: "ساعت زیرنویس", forwarded: "پیامت رو برای پشتیبانی فرستادم.",
    help: "اگه پرداختت مشکلی داشت، /paysupport رو با توضیحت توی یه پیام بفرست.",
    receiptApproved: "✅ رسیدت تأیید شد و خریدت رو فعال کردم.",
    receiptRejected: "رسیدت تأیید نشد. اگه پول رو واریز کردی، از /paysupport پیگیری کن.",
    receiptReviewed: "این رسید قبلاً بررسی شده.",
    receiptOwner: "فقط ادمین اصلی می‌تونه رسید رو بررسی کنه.",
  },
  en: {
    pro: "Unlimited plan", subtitle: "Subtitle time you’ve got left", left: "Free data left",
    account: "My account", back: "‹ Back", unlimited: "Your downloads are unlimited", mb: "MB",
    buy: "Get unlimited", extra: "Add subtitle time", pay: "Pay",
    support: "Payment help", paid: "✅ Payment went through. I’ve recorded your purchase.",
    stale: "This payment link has expired. Start a fresh payment.",
    down: "Something went wrong. Give it another try in a moment.",
    quota: "You get 300 MB free every day. This file won’t fit in what’s left. Pick a smaller file or get Unlimited.",
    exhausted: "You’ve used up today’s free data. Get Unlimited if you’d like to keep downloading right now.",
    privateBuy: "To subscribe, send /buy in a private chat with the bot.",
    adult: "You can download from Pornhub with the Unlimited plan.",
    needPlan: "Get a subscription first to add AI subtitles to your videos.",
    noTime: "You’re a little short on subtitle time for this video. Tap below to add more.",
    planDesc: "Download for 30 days with no daily data limit. Pornhub downloads and one hour of AI subtitles are included.",
    extraDesc: "Use + and − to pick how many hours you want. You can use them with an active subscription.",
    hours: "subtitle hours", forwarded: "I sent your message to support.",
    help: "Need a hand with a payment? Send /paysupport and tell us what happened in the same message.",
    receiptApproved: "✅ Your receipt was approved and your purchase is active.",
    receiptRejected: "Your receipt wasn’t approved. If you sent the transfer, reach out with /paysupport.",
    receiptReviewed: "This receipt has already been checked.",
    receiptOwner: "Only the bot owner can check receipts.",
  },
  ru: {
    pro: "Безлимит", subtitle: "Осталось времени для субтитров", left: "Осталось бесплатного трафика",
    account: "Мой аккаунт", back: "‹ Назад", unlimited: "Скачивай без лимита", mb: "МБ",
    buy: "Подключить безлимит", extra: "Добавить время для субтитров", pay: "Оплатить",
    support: "Помощь с оплатой", paid: "✅ Оплата прошла. Покупка записана.",
    stale: "Срок оплаты истёк. Попробуй начать оплату заново.",
    down: "Что-то пошло не так. Попробуй ещё раз чуть позже.",
    quota: "Каждый день у тебя есть 300 МБ бесплатно. Этот файл не помещается в остаток. Выбери файл поменьше или подключи безлимит.",
    exhausted: "Бесплатный трафик на сегодня закончился. Чтобы продолжить скачивать прямо сейчас, можешь подключить безлимит.",
    privateBuy: "Чтобы подключить подписку, отправь /buy в личном чате с ботом.",
    adult: "С безлимитом можно скачивать видео с Pornhub.",
    needPlan: "Чтобы добавить ИИ-субтитры к видео, сначала подключи подписку.",
    noTime: "Для этого видео не хватает времени субтитров. Нажми кнопку ниже, чтобы добавить время.",
    planDesc: "Скачивай 30 дней без суточного лимита. Загрузки с Pornhub и один час ИИ-субтитров уже включены.",
    extraDesc: "Выбери количество часов кнопками + и −. Использовать их можно с активной подпиской.",
    hours: "ч субтитров", forwarded: "Я передал твоё сообщение в поддержку.",
    help: "Нужна помощь с оплатой? Отправь /paysupport и расскажи, что случилось, в одном сообщении.",
    receiptApproved: "✅ Чек подтверждён, покупка уже активна.",
    receiptRejected: "Чек не подтвердили. Если перевод уже отправлен, напиши через /paysupport.",
    receiptReviewed: "Этот чек уже проверили.",
    receiptOwner: "Проверять чеки может только владелец бота.",
  },
} as const;
const purchaseButton = (language: Language, extra: boolean) => ({ inline_keyboard: [[extra
  ? { text: messages[language].extra, callback_data: "billing:hours:1" }
  : { text: `${messages[language].buy} · ⭐ ${PLAN_STARS}`, callback_data: "billing:plan" }]] });
export const billingEnabled = (env: { BILLING_ENABLED?: string }) => env.BILLING_ENABLED === "1";
const newId = () => crypto.randomUUID().replace(/-/g, "");

export async function billingAction<T>(env: BillingEnv, userId: number, action: Action): Promise<T> {
  if (!env.ADMIN_STATS || !Number.isSafeInteger(userId) || userId < 1) throw new Error("BILLING_UNAVAILABLE");
  const response = await env.ADMIN_STATS.getByName(`billing:${userId}`).fetch("https://billing/billing", {
    method: "POST", body: JSON.stringify(action),
  });
  if (!response.ok) throw new Error("BILLING_UNAVAILABLE");
  return response.json();
}

async function telegram<T>(env: BillingEnv, method: string, payload: object): Promise<T> {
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
const tomanPending = "رسیدت منتظر بررسیه. نتیجه رو همین‌جا بهت خبر می‌دم.";

async function submitTelegramReceipt(env: BillingEnv, user: number, owner: number, order: TomanOrder,
  file: ReceiptFile, photo: boolean): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(file.file_unique_id));
  const digest = [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const claim = await env.ADMIN_STATS?.getByName("toman-receipt-digests").fetch("https://billing/billing", {
    method: "POST", body: JSON.stringify({ op: "toman-claim-digest", digest, userId: user }),
  });
  if (!claim?.ok) throw new Error("BILLING_UNAVAILABLE");
  if (!(await claim.json() as BillingReply).ok) return "این رسید قبلاً ثبت شده. اگه فکر می‌کنی اشتباهی شده، /paysupport رو بزن.";
  const submitted = await billingAction<BillingReply>(env, user, { op: "toman-submit", id: order.id, digest });
  if (!submitted.ok) return submitted.pending ? tomanPending : "این رسید یا سفارش قبلاً ثبت شده. برای پیگیری /paysupport رو بزن.";
  const product = order.kind === "plan" ? "اشتراک نامحدود ۳۰روزه" : `${order.hours} ساعت زیرنویس`;
  try {
    await telegram(env, photo ? "sendPhoto" : "sendDocument", {
      chat_id: owner, [photo ? "photo" : "document"]: file.file_id, protect_content: true,
      caption: `رسید کارت‌به‌کارت Downloader\nکاربر: ${user}\n${product} · ${tomanText(order.amount)}\nقبل از تأیید، واریز رو با گردش حساب تطبیق بده.`,
      reply_markup: { inline_keyboard: [[{ text: "تأیید پرداخت", callback_data: `tm:a:${user}:${order.id}` },
        { text: "رد رسید", callback_data: `tm:r:${user}:${order.id}` }]] },
    });
  } catch {
    await billingAction(env, user, { op: "toman-failed", id: order.id });
    return "رسید به ادمین نرسید. لطفاً همین رسید رو دوباره بفرست.";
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

function dataSize(bytes: number, language: Language): string {
  const amount = new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(bytes / 1e6);
  return `${amount} ${messages[language].mb}`;
}

function invoiceId(payload: unknown, userId: number): string | undefined {
  const m = /^bd1:([1-9]\d{0,15}):([a-f0-9]{32})$/.exec(typeof payload === "string" ? payload : "");
  return m && Number(m[1]) === userId ? m[2] : undefined;
}

export async function handleBillingUpdate(env: BillingEnv, update: Update, owner: number): Promise<Response | null> {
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
      chat_id: id, text: labels.paid,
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
  const menu = (text: string, buttons: MenuButton[][]) => {
    const heading = text.split("\n", 1)[0];
    return telegram(env, callback?.message ? "editMessageText" : "sendMessage", {
      chat_id: id, ...(callback?.message ? { message_id: callback.message.message_id } : {}),
      text, entities: [{ type: "bold", offset: 0, length: heading.length }], reply_markup: { inline_keyboard: buttons },
    });
  };
  try {
    if (card && receipt) {
      const order = await billingAction<TomanOrder | null>(env, id, { op: "toman-current" });
      if (!order) return null;
      const accepted = receipt.file_id && receipt.file_unique_id && (photo || /^(application\/pdf|image\/(jpeg|png|webp))$/.test(receipt.mime_type || ""));
      const reply = accepted ? await submitTelegramReceipt(env, id, owner, order, receipt, Boolean(photo))
        : "لطفاً عکس رسید یا فایل PDF رو بفرست.";
      await telegram(env, "sendMessage", { chat_id: id, text: reply });
      return Response.json({ ok: true });
    }
    const bank = /^billing:bank:(plan|hours):([1-9]\d{0,12})$/.exec(data);
    if (card && bank) {
      const kind = bank[1];
      const hours = Number(bank[2]);
      const order = await billingAction<BillingReply>(env, id, { op: "toman-order", id: newId(), kind, hours });
      const parent = kind === "hours" ? `billing:hours:${hours}` : "billing:plan";
      if (!order.ok) await menu(order.pending ? tomanPending : labels.needPlan, [[back(parent)]]);
      else {
        const number = card.match(/.{4}/g)!.join(" ");
        await menu(`کارت‌به‌کارت\n\nمبلغ واریز · ${tomanText(order.amount!)}\nشماره کارت · ${number}\n\nبعد از واریز، همین‌جا عکس یا PDF رسید رو بفرست. خریدت بعد از بررسی ادمین فعال می‌شه.`,
          [[{ text: "کپی شماره کارت", copy_text: { text: card } }], [back(`billing:bankback:${order.id}`)]]);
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
      const usage = active ? labels.unlimited : `${labels.left} · ${dataSize(account.bytes, language)} / ${dataSize(DAILY_DOWNLOAD_BYTES, language)}`;
      await menu(`${labels.account}\n\n${usage}\n${labels.subtitle} · ${subtitleTime(account.seconds, language)}`, [
        ...purchaseButton(language, false).inline_keyboard,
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
        await menu(`${labels.extra}\n\n${labels.extraDesc}`, [[
          { text: "−", callback_data: `billing:hours:${Math.max(1, hours - 1)}` },
          { text: String(hours), callback_data: `billing:hours:${hours}` },
          { text: "+", callback_data: `billing:hours:${Math.min(MAX_EXTRA_HOURS, hours + 1)}` },
        ], [{ text: `${labels.pay} · ⭐ ${hours * SUBTITLE_HOUR_STARS}`, callback_data: `billing:add:${hours}` }], [back()]]);
      } else {
        const orderId = newId();
        const kind = units ? "hours" : "plan";
        const order = await billingAction<BillingReply>(env, id, { op: "order", id: orderId, kind, hours });
        if (!order.ok) {
          await menu(`${labels.pro}\n\n${labels.needPlan}`, [...purchaseButton(language, false).inline_keyboard, [back()]]);
        } else {
          const title = kind === "plan" ? labels.pro : `${hours} ${labels.hours}`;
          const description = kind === "plan" ? labels.planDesc : labels.extraDesc;
          const canBankPay = card && (kind === "plan" || hours <= MAX_TOMAN_HOURS);
          const url = await telegram<string>(env, "createInvoiceLink", { title, description,
            payload: `bd1:${id}:${orderId}`, provider_token: "", currency: "XTR",
            prices: [{ label: title, amount: order.stars }],
          }).catch(error => {
            if (!canBankPay) throw error;
            return undefined;
          });
          await menu(`${title}\n\n${description}`, [
            ...(url ? [[{ text: `${labels.pay} · ⭐ ${order.stars}`, url }]] : []),
            ...(canBankPay
              ? [[{ text: "کارت‌به‌کارت", callback_data: `billing:bank:${kind}:${hours}` }]] : []),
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
  if (decision.ok) {
    const recipient = messages[await userLanguage(env, user)];
    await telegram(env, "sendMessage", { chat_id: user, text: recipient[label] }).catch(() => {});
  }
  return Response.json({ ok: true });
}

export async function billingNotice(env: BillingEnv, id: number, language: Language,
  issue: "quota" | "exhausted" | "adult" | "needPlan" | "noTime" | "down", chatId = id): Promise<void> {
  const labels = messages[language];
  const account = issue === "quota" && chatId === id
    ? await billingAction<BillingAccount>(env, id, { op: "account" }).catch(() => null) : null;
  let text = account?.exhausted ? labels.exhausted : labels[issue];
  if (account && account.bytes > 0) text += `\n${labels.left} · ${dataSize(account.bytes, language)}`;
  let reply_markup;
  if (chatId === id && issue !== "down") reply_markup = purchaseButton(language, issue === "noTime");
  if (chatId !== id && (issue === "quota" || issue === "exhausted")) {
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
  if (result.exhausted && notice)
    await billingNotice(env, id, notice.language, "exhausted", notice.chatId).catch(() => console.warn("download allowance notification unavailable"));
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
  const hold = await holdUsage(env, userId, "bytes", bytes || DAILY_DOWNLOAD_BYTES);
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
