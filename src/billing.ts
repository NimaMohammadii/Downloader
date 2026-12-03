import { currentLanguage, type Language } from "./localization";
import { MAX_EXTRA_HOURS, PLAN_STARS, SUBTITLE_HOUR_STARS, type BillingAccount } from "./billing-store";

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
    account: "حساب من", free: "پلن رایگان", pro: "اشتراک نامحدود", daily: "حجم رایگان باقی‌مانده",
    unlimited: "حجم دانلود نامحدود", expires: "اعتبار اشتراک تا", subtitle: "زمان باقی‌ماندهٔ زیرنویس",
    buy: "خرید اشتراک", extend: "تمدید اشتراک", extra: "شارژ زیرنویس", back: "بازگشت", pay: "پرداخت",
    support: "پشتیبانی پرداخت", paid: "✅ پرداخت ثبت شد.", stale: "این پرداخت منقضی شده یا معتبر نیست.",
    down: "حساب موقتاً در دسترس نیست. کمی بعد دوباره امتحان کن.",
    quota: "حجم این فایل از سهمیهٔ رایگان باقی‌مانده بیشتر است. فایل کوچک‌تر انتخاب کن یا اشتراک بگیر.",
    adult: "دانلود Pornhub با اشتراک نامحدود فعال می‌شود.",
    needPlan: "برای زیرنویس هوش مصنوعی ابتدا اشتراک را فعال کن.", noTime: "برای مدت این ویدیو زمان زیرنویس کافی نیست. از حساب من زمان اضافه بخر.",
    planDesc: "۳۰ روز دانلود نامحدود با سقف فنی هر فایل و یک ساعت زیرنویس هوش مصنوعی.",
    extraDesc: "هر ساعت به اعتبار زیرنویس اضافه می‌شود و با اشتراک فعال قابل استفاده است.",
    hours: "ساعت زیرنویس", forwarded: "پیام پرداخت برای پشتیبانی فرستاده شد.",
    help: "برای پیگیری، /paysupport را همراه با توضیح مشکلت در یک پیام بفرست.",
  },
  en: {
    account: "My account", free: "Free plan", pro: "Unlimited plan", daily: "Free download allowance left",
    unlimited: "Unlimited download volume", expires: "Subscription expires", subtitle: "Subtitle time remaining",
    buy: "Get unlimited", extend: "Extend subscription", extra: "Add subtitle time", back: "Back", pay: "Pay",
    support: "Payment support", paid: "✅ Payment recorded.", stale: "This payment is invalid or has expired.",
    down: "Your account is temporarily unavailable. Try again shortly.",
    quota: "This file exceeds your remaining free allowance. Pick a smaller file or get a subscription.",
    adult: "Pornhub downloads require the Unlimited plan.",
    needPlan: "Activate a subscription to use AI subtitles.", noTime: "There is not enough subtitle time for this video. Add time under My account.",
    planDesc: "30 days of unlimited download volume within each file's technical limit, plus one hour of AI subtitles.",
    extraDesc: "Each hour adds subtitle time you can use with an active subscription.",
    hours: "subtitle hours", forwarded: "Your payment support message was sent.",
    help: "Send /paysupport followed by a description of the issue in the same message.",
  },
  ru: {
    account: "Мой аккаунт", free: "Бесплатный тариф", pro: "Безлимитный тариф", daily: "Остаток бесплатного трафика",
    unlimited: "Безлимитный объём загрузок", expires: "Подписка действует до", subtitle: "Осталось времени субтитров",
    buy: "Купить безлимит", extend: "Продлить подписку", extra: "Добавить время субтитров", back: "Назад", pay: "Оплатить",
    support: "Помощь с оплатой", paid: "✅ Оплата зарегистрирована.", stale: "Платёж недействителен или просрочен.",
    down: "Аккаунт временно недоступен. Попробуйте чуть позже.",
    quota: "Файл превышает остаток бесплатного трафика. Выберите меньший файл или оформите подписку.",
    adult: "Загрузка с Pornhub доступна на безлимитном тарифе.",
    needPlan: "Для ИИ-субтитров нужна активная подписка.", noTime: "Для этого видео не хватает времени субтитров. Пополните баланс в разделе «Мой аккаунт».",
    planDesc: "30 дней безлимитных загрузок с техническим ограничением размера файла и один час ИИ-субтитров.",
    extraDesc: "Каждый час пополняет баланс субтитров, доступный при активной подписке.",
    hours: "ч субтитров", forwarded: "Запрос по оплате отправлен в поддержку.",
    help: "Отправьте /paysupport и описание проблемы в одном сообщении.",
  },
} as const;
const accountButton = (language: Language) => ({ inline_keyboard: [[{ text: messages[language].account, callback_data: "billing:account" }]] });
export const billingKeyboard = (env: { BILLING_ENABLED?: string }) => env.BILLING_ENABLED === "1"
  ? accountButton(currentLanguage()) : { inline_keyboard: [] };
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

async function sendAccount(env: BillingEnv, id: number, language: Language, messageId?: number): Promise<void> {
  const labels = messages[language];
  const account = await billingAction<BillingAccount>(env, id, { op: "account" });
  const active = account.expires > Date.now();
  const date = active ? new Intl.DateTimeFormat(language, { dateStyle: "medium", timeZone: "Asia/Tehran" }).format(account.expires) : "";
  const text = [labels.account, active ? labels.pro : labels.free,
    active ? labels.unlimited : `${labels.daily} · ${(account.bytes / 1e6).toFixed(1)} / 300 MB`,
    ...(active ? [`${labels.expires} · ${date}`] : []), `${labels.subtitle} · ${timeLeft(account.seconds)}`,
  ].join("\n");
  const inline_keyboard = [[{ text: `${active ? labels.extend : labels.buy} · ⭐ ${PLAN_STARS}`, callback_data: "billing:plan" }],
    ...(active ? [[{ text: labels.extra, callback_data: "billing:hours:1" }]] : []),
    [{ text: labels.support, callback_data: "billing:help" }]];
  await telegram(env, messageId ? "editMessageText" : "sendMessage", { chat_id: id,
    ...(messageId ? { message_id: messageId } : {}), text, reply_markup: { inline_keyboard } });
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
  const command = /^\/(account|paysupport)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i.exec(message?.text || "");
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
      chat_id: id, text: labels.paid, reply_markup: accountButton(language),
    }).catch(() => console.warn("billing receipt notification unavailable"));
    return Response.json({ ok: true });
  }
  const chat = callback?.message?.chat ?? message?.chat;
  if (chat?.id !== id) {
    if (callback) await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return Response.json({ ok: true });
  }
  if (callback) await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
  try {
    if (command?.[1].toLowerCase() === "paysupport" && command[2]?.trim()) {
      await telegram(env, "sendMessage", { chat_id: owner, text: `${labels.support} · ${id}\n${command[2].trim().slice(0, 1000)}` });
      await telegram(env, "sendMessage", { chat_id: id, text: labels.forwarded });
    } else if (command?.[1].toLowerCase() === "paysupport" || data === "billing:help") {
      await telegram(env, "sendMessage", { chat_id: id, text: labels.help, reply_markup: accountButton(language) });
    } else if (command || data === "billing:account") {
      await sendAccount(env, id, language, callback?.message?.message_id);
    } else {
      const units = /^billing:(hours|add):([1-9]\d{0,12})$/.exec(data);
      const hours = Number(units?.[2] || 1);
      if ((!units && data !== "billing:plan") || hours > MAX_EXTRA_HOURS) return Response.json({ ok: true });
      if (units?.[1] === "hours") {
        await telegram(env, "editMessageText", { chat_id: id, message_id: callback?.message?.message_id,
          text: `${labels.extra}\n${hours} ${labels.hours} · ⭐ ${hours * SUBTITLE_HOUR_STARS}\n${labels.extraDesc}`,
          reply_markup: { inline_keyboard: [[
            { text: "−", callback_data: `billing:hours:${Math.max(1, hours - 1)}` },
            { text: String(hours), callback_data: `billing:hours:${hours}` },
            { text: "+", callback_data: `billing:hours:${Math.min(MAX_EXTRA_HOURS, hours + 1)}` },
          ], [{ text: `${labels.pay} · ⭐ ${hours * SUBTITLE_HOUR_STARS}`, callback_data: `billing:add:${hours}` }],
          [{ text: labels.back, callback_data: "billing:account" }]] },
        });
      } else {
        const orderId = newId();
        const kind = units ? "hours" : "plan";
        const order = await billingAction<BillingReply>(env, id, { op: "order", id: orderId, kind, hours });
        if (!order.ok) {
          await telegram(env, "sendMessage", { chat_id: id, text: labels.needPlan, reply_markup: accountButton(language) });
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

export async function billingNotice(env: BillingEnv, id: number, language: Language,
  issue: "quota" | "adult" | "needPlan" | "noTime" | "down", chatId = id): Promise<void> {
  await telegram(env, "sendMessage", { chat_id: chatId, text: messages[language][issue],
    ...(chatId === id ? { reply_markup: accountButton(language) } : {}) });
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
      reply_markup: accountButton(language),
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
  const hold = await holdUsage(env, userId, "bytes", bytes || 300_000_000);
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
