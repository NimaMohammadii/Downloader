import { currentLanguage, userLanguage, type Language } from "./localization";
import { DAILY_DOWNLOAD_BYTES, MAX_EXTRA_HOURS, PLAN_STARS, SUBTITLE_HOUR_STARS, type BillingAccount } from "./billing-store";

type BillingEnv = { BILLING_ENABLED?: string; BOT_TOKEN: string; ADMIN_STATS?: {
  getByName(name: string): { fetch(input: string, init?: RequestInit): Promise<Response> };
} };
type Payment = { currency?: string; total_amount?: number; invoice_payload?: string; telegram_payment_charge_id?: string };
type Update = { message?: { from?: { id: number }; chat: { id: number; type?: string }; text?: string;
  successful_payment?: Payment; refunded_payment?: Payment };
  pre_checkout_query?: Payment & { id: string; from: { id: number } };
  callback_query?: { id: string; from: { id: number }; data?: string; message?: { message_id: number; chat: { id: number } } };
};
type BillingReply = { ok: boolean; id?: string; unlimited?: boolean; changed?: boolean; stars?: number; seconds?: number };
type Action = { op: string; [key: string]: unknown };
const messages = {
  fa: {
    pro: "اشتراک نامحدود", subtitle: "زمان زیرنویسی که برات مونده", left: "حجم رایگان باقی‌مونده",
    buy: "اشتراک نامحدود بگیر", extra: "زمان زیرنویس اضافه کن", pay: "پرداخت",
    support: "کمک برای پرداخت", paid: "✅ پرداختت انجام شد و خریدت رو ثبت کردم.",
    stale: "این پرداخت دیگه معتبر نیست. یه پرداخت تازه شروع کن.",
    down: "یه مشکلی پیش اومد. چند لحظه دیگه دوباره امتحان کن.",
    quota: "روزی ۳۰۰ مگ دانلود رایگان داری. این فایل توی حجم باقی‌مونده جا نمی‌شه. می‌تونی فایل کم‌حجم‌تر بگیری یا اشتراک نامحدود فعال کنی.",
    adult: "برای دانلود از Pornhub می‌تونی اشتراک نامحدود بگیری.",
    needPlan: "اگه می‌خوای روی ویدیو زیرنویس بذاری، اول اشتراک رو فعال کن.",
    noTime: "زمان زیرنویست برای این ویدیو کمه. از دکمهٔ پایین می‌تونی زمان اضافه بگیری.",
    planDesc: "تا ۳۰ روز بدون سقف حجمی روزانه دانلود کن. یک ساعت زیرنویس هوش مصنوعی هم همراه اشتراکته.",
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
    buy: "Get unlimited", extra: "Add subtitle time", pay: "Pay",
    support: "Payment help", paid: "✅ Payment went through. I’ve recorded your purchase.",
    stale: "This payment link has expired. Start a fresh payment.",
    down: "Something went wrong. Give it another try in a moment.",
    quota: "You get 300 MB free every day. This file won’t fit in what’s left. Pick a smaller file or get Unlimited.",
    adult: "You can download from Pornhub with the Unlimited plan.",
    needPlan: "Get a subscription first to add AI subtitles to your videos.",
    noTime: "You’re a little short on subtitle time for this video. Tap below to add more.",
    planDesc: "Download for 30 days with no daily data limit. One hour of AI subtitles is included.",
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
    buy: "Подключить безлимит", extra: "Добавить время для субтитров", pay: "Оплатить",
    support: "Помощь с оплатой", paid: "✅ Оплата прошла. Покупка записана.",
    stale: "Срок оплаты истёк. Попробуй начать оплату заново.",
    down: "Что-то пошло не так. Попробуй ещё раз чуть позже.",
    quota: "Каждый день у тебя есть 300 МБ бесплатно. Этот файл не помещается в остаток. Выбери файл поменьше или подключи безлимит.",
    adult: "С безлимитом можно скачивать видео с Pornhub.",
    needPlan: "Чтобы добавить ИИ-субтитры к видео, сначала подключи подписку.",
    noTime: "Для этого видео не хватает времени субтитров. Нажми кнопку ниже, чтобы добавить время.",
    planDesc: "Скачивай 30 дней без суточного лимита трафика. Один час ИИ-субтитров уже включён.",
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

function timeLeft(seconds: number): string {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(unit => String(unit).padStart(2, "0")).join(":");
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
  const command = /^\/(buy|paysupport)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i.exec(message?.text || "");
  const data = callback?.data || "";
  if (!checkout && !transfer && (!billingEnabled(env) || !command && !data.startsWith("billing:"))) return null;
  const language = currentLanguage();
  const labels = messages[language];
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
  if (data === "billing:account" && callback?.message) {
    await telegram(env, "editMessageReplyMarkup", { chat_id: id, message_id: callback.message.message_id,
      reply_markup: { inline_keyboard: [] },
    }).catch(() => {});
    return Response.json({ ok: true });
  }
  try {
    if (command?.[1].toLowerCase() === "paysupport" && command[2]?.trim()) {
      await telegram(env, "sendMessage", { chat_id: owner, text: `${labels.support} · ${id}\n${command[2].trim().slice(0, 1000)}` });
      await telegram(env, "sendMessage", { chat_id: id, text: labels.forwarded });
    } else if (command?.[1].toLowerCase() === "paysupport" || data === "billing:help") {
      await telegram(env, "sendMessage", { chat_id: id, text: labels.help });
    } else {
      const units = /^billing:(hours|add):([1-9]\d{0,12})$/.exec(data);
      const hours = Number(units?.[2] || 1);
      if ((!units && data !== "billing:plan" && command?.[1].toLowerCase() !== "buy") || hours > MAX_EXTRA_HOURS) return Response.json({ ok: true });
      if (units?.[1] === "hours") {
        await telegram(env, "editMessageText", { chat_id: id, message_id: callback?.message?.message_id,
          text: `${labels.extra}\n${hours} ${labels.hours} · ⭐ ${hours * SUBTITLE_HOUR_STARS}\n${labels.extraDesc}`,
          reply_markup: { inline_keyboard: [[
            { text: "−", callback_data: `billing:hours:${Math.max(1, hours - 1)}` },
            { text: String(hours), callback_data: `billing:hours:${hours}` },
            { text: "+", callback_data: `billing:hours:${Math.min(MAX_EXTRA_HOURS, hours + 1)}` },
          ], [{ text: `${labels.pay} · ⭐ ${hours * SUBTITLE_HOUR_STARS}`, callback_data: `billing:add:${hours}` }]] },
        });
      } else {
        const orderId = newId();
        const kind = units ? "hours" : "plan";
        const order = await billingAction<BillingReply>(env, id, { op: "order", id: orderId, kind, hours });
        if (!order.ok) {
          await telegram(env, "sendMessage", { chat_id: id, text: labels.needPlan, reply_markup: purchaseButton(language, false) });
        } else {
          const title = kind === "plan" ? labels.pro : `${hours} ${labels.hours}`;
          await telegram(env, "sendInvoice", { chat_id: id, title,
            description: kind === "plan" ? labels.planDesc : labels.extraDesc,
            payload: `bd1:${id}:${orderId}`, provider_token: "", currency: "XTR",
            prices: [{ label: title, amount: order.stars }], start_parameter: "billing",
          });
        }
      }
    }
  } catch {
    await telegram(env, "sendMessage", { chat_id: id, text: labels.down }).catch(() => {});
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
  issue: "quota" | "adult" | "needPlan" | "noTime" | "down", chatId = id): Promise<void> {
  const labels = messages[language];
  const account = issue === "quota" && chatId === id
    ? await billingAction<BillingAccount>(env, id, { op: "account" }).catch(() => null) : null;
  const left = account ? `\n${labels.left} · ${new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(account.bytes / 1e6)} MB` : "";
  await telegram(env, "sendMessage", { chat_id: chatId, text: labels[issue] + left,
    ...(chatId === id && issue !== "down" ? { reply_markup: purchaseButton(language, issue === "noTime") } : {}) });
}

export async function holdUsage(env: BillingEnv, id: number, kind: "bytes" | "seconds", amount: number): Promise<BillingReply> {
  if (!billingEnabled(env)) return { ok: true };
  const reply = await billingAction<BillingReply>(env, id, { op: "hold", id: newId(), kind, amount });
  return reply;
}

export async function finishUsage(env: BillingEnv, id: number, hold: string, op: "use" | "release", amount?: number,
  language?: Language): Promise<void> {
  const result = await billingAction<BillingReply>(env, id, { op, id: hold, amount });
  if (op === "use" && language && result.changed)
    await telegram(env, "sendMessage", { chat_id: id, text: `${messages[language].subtitle} · ${timeLeft(result.seconds ?? 0)}`,
      reply_markup: purchaseButton(language, true),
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
  if (hold.id) await finishUsage(env, userId, hold.id, "use", deliveredBytes(result) ?? bytes ?? undefined)
    .catch(() => console.warn("download allowance settlement unavailable"));
  return result;
}
