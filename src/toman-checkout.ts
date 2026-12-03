import { billingAction, billingEnabled } from "./billing";
import { PLAN_TOMAN, SUBTITLE_HOUR_TOMAN } from "./billing-store";
import { currentLanguage, isLanguage, userLanguage, type Language } from "./localization";

type Env = Parameters<typeof billingAction>[0] & { TOMAN_CARD_NUMBER?: string };
type Update = { message?: { from?: { id: number }; chat: { id: number }; text?: string };
  callback_query?: { id: string; from: { id: number }; data?: string; message?: { message_id: number; chat: { id: number } } } };
type Reply = { ok: boolean; id?: string; amount?: number; kind?: string; hours?: number };
type Status = { receipt: string | null; active: boolean };
type Locale = typeof copy[Language];

const PATH = "/toman";
const COOKIE = "__Host-downloader-toman";
const SESSION_TIME = 30 * 60;
const FILE_LIMIT = 5_000_000;
const encoder = new TextEncoder();
const copy = {
  fa: {
    title: "پرداخت تومانی دانلودر", login: "ورود به حساب", loginHelp: "در چت خصوصی ربات Downloader، دستور /webcode را بفرست و کد را اینجا وارد کن.",
    enter: "کد ورود", invalidCode: "کد معتبر نیست یا مهلتش تمام شده. یک کد تازه بگیر.",
    code: "کد ورود وب دانلودر. این کد فقط یک‌بار و تا ۱۰ دقیقه اعتبار دارد.",
    codeCopy: "کپی کد ورود", card: "شماره کارت", copy: "کپی شماره کارت", copied: "کپی شد", copyError: "شماره کارت را انتخاب و کپی کن.",
    plan: "اشتراک نامحدود ۳۰روزه با یک ساعت زیرنویس", hours: "ساعت اضافهٔ زیرنویس", amount: "مبلغ دقیق واریز",
    toman: "تومان", receipt: "تصویر یا PDF رسید، حداکثر ۵ مگابایت", submit: "ارسال رسید",
    pending: "رسید در انتظار بررسی ادمین است.", approved: "✅ رسید تأیید شد و خرید به حسابت اضافه شد.",
    rejected: "رسید تأیید نشد. پرداخت را بررسی کن و در صورت نیاز با پشتیبانی تماس بگیر.",
    failed: "رسید به ادمین نرسید. همان رسید را دوباره بارگذاری کن.", invalid: "رسید یا جزئیات خرید معتبر نیست.",
    duplicate: "این رسید قبلاً ثبت شده یا یک رسید در انتظار بررسی داری.", approve: "تأیید پرداخت", reject: "رد رسید",
    reviewed: "رسید قبلاً بررسی شده است.", mainOnly: "بررسی رسید فقط با حساب ادمین اصلی انجام می‌شود.",
    reviewTitle: "رسید کارت‌به‌کارت دانلودر", reviewHelp: "واریز را با گردش حساب تطبیق بده، سپس تأیید کن.",
    retry: "پرداخت وب موقتاً در دسترس نیست. کمی بعد دوباره امتحان کن.",
    browser: "این صفحه را در مرورگر مستقل، مثل Safari یا Chrome باز کن.", logout: "خروج",
  },
  en: {
    title: "Downloader bank transfer", login: "Sign in", loginHelp: "Send /webcode to Downloader in a private Telegram chat and enter the code here.",
    enter: "Sign-in code", invalidCode: "This code is invalid or expired. Request a fresh code.",
    code: "Downloader web sign-in code. It can be used once within 10 minutes.",
    codeCopy: "Copy sign-in code", card: "Card number", copy: "Copy card number", copied: "Copied", copyError: "Select and copy the card number.",
    plan: "30-day Unlimited plan with one subtitle hour", hours: "Extra subtitle hours", amount: "Exact transfer amount",
    toman: "toman", receipt: "Receipt image or PDF, up to 5 MB", submit: "Submit receipt",
    pending: "Your receipt is awaiting review.", approved: "✅ Receipt approved. Your purchase was added to your account.",
    rejected: "Your receipt was rejected. Check the transfer and contact support if needed.",
    failed: "The receipt did not reach the reviewer. Upload the same receipt again.", invalid: "The receipt or purchase details are invalid.",
    duplicate: "This receipt was already submitted or you have another receipt awaiting review.", approve: "Approve payment", reject: "Reject receipt",
    reviewed: "This receipt has already been reviewed.", mainOnly: "Only the primary admin can review receipts.",
    reviewTitle: "Downloader bank transfer receipt", reviewHelp: "Match the transfer against the bank statement before approving.",
    retry: "Web payments are temporarily unavailable. Try again shortly.",
    browser: "Open this page in a standalone browser such as Safari or Chrome.", logout: "Sign out",
  },
  ru: {
    title: "Банковский перевод Downloader", login: "Войти", loginHelp: "Отправьте /webcode боту Downloader в личном чате и введите код здесь.",
    enter: "Код входа", invalidCode: "Код недействителен или просрочен. Запросите новый код.",
    code: "Код входа в веб-версию Downloader. Действует один раз в течение 10 минут.",
    codeCopy: "Скопировать код", card: "Номер карты", copy: "Скопировать номер карты", copied: "Скопировано", copyError: "Выделите и скопируйте номер карты.",
    plan: "Безлимит на 30 дней и один час субтитров", hours: "Дополнительные часы субтитров", amount: "Точная сумма перевода",
    toman: "томанов", receipt: "Чек в виде изображения или PDF, до 5 МБ", submit: "Отправить чек",
    pending: "Чек ожидает проверки.", approved: "✅ Чек подтверждён. Покупка зачислена на ваш аккаунт.",
    rejected: "Чек отклонён. Проверьте перевод и при необходимости обратитесь в поддержку.",
    failed: "Чек не доставлен на проверку. Загрузите тот же чек ещё раз.", invalid: "Чек или данные покупки недействительны.",
    duplicate: "Чек уже отправлен либо другой чек ожидает проверки.", approve: "Подтвердить оплату", reject: "Отклонить чек",
    reviewed: "Этот чек уже проверен.", mainOnly: "Чеки проверяет только главный администратор.",
    reviewTitle: "Чек банковского перевода Downloader", reviewHelp: "Сверьте перевод с выпиской перед подтверждением.",
    retry: "Оплата на сайте временно недоступна. Попробуйте позже.",
    browser: "Откройте страницу в отдельном браузере, например Safari или Chrome.", logout: "Выйти",
  },
} as const;

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(value => value.toString(16).padStart(2, "0")).join("");
const digest = async (value: string | ArrayBuffer) => hex(await crypto.subtle.digest("SHA-256", typeof value === "string" ? encoder.encode(value) : value));
const id = () => crypto.randomUUID().replace(/-/g, "");
const card = (env: Env) => /^\d{16}$/.test(env.TOMAN_CARD_NUMBER || "") ? env.TOMAN_CARD_NUMBER : undefined;
const format = (amount: number, language: Language) => new Intl.NumberFormat(language).format(amount);

async function signature(env: Env, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(env.BOT_TOKEN), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode("toman-web:" + body)));
}

async function session(request: Request, env: Env): Promise<number | null> {
  const value = request.headers.get("cookie")?.split(/;\s*/).find(part => part.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
  const match = /^(\d{1,16})\.(\d{10})\.([a-f0-9]{64})$/.exec(value || "");
  if (!match || Number(match[2]) <= Date.now() / 1000 || !Number.isSafeInteger(Number(match[1]))) return null;
  const expected = await signature(env, match[1] + "." + match[2]);
  let different = 0;
  for (let i = 0; i < expected.length; i++) different |= expected.charCodeAt(i) ^ match[3].charCodeAt(i);
  return different ? null : Number(match[1]);
}

function redirect(language: Language, cookie?: string): Response {
  return new Response(null, { status: 303, headers: { location: `${PATH}?lang=${language}`, "cache-control": "no-store",
    ...(cookie !== undefined ? { "set-cookie": `${COOKIE}=${cookie}; Path=/; Max-Age=${cookie ? SESSION_TIME : 0}; HttpOnly; Secure; SameSite=Strict` } : {}) } });
}

function page(language: Language, content: string, status = 200): Response {
  const t = copy[language];
  const nonce = id();
  return new Response(`<!doctype html><html lang="${language}" dir="${language === "fa" ? "rtl" : "ltr"}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t.title}</title>
<style nonce="${nonce}">*{box-sizing:border-box}body{margin:0;padding:24px 16px;background:#11141a;color:#f4f6fb;font:16px/1.6 system-ui}main{max-width:520px;margin:0 auto}nav{display:flex;gap:12px}a{color:#b4d2ff}h1{font-size:clamp(23px,6vw,32px)}section,form{display:grid;gap:12px}section{padding:18px;border:1px solid #363b48;border-radius:16px;background:#191d26;margin-block:16px}label{display:grid;gap:6px}label:has(input[type=radio]){display:flex;align-items:center}input,button{padding:10px 12px;border:1px solid #525b6d;border-radius:9px;font:inherit;color:inherit;background:#262c39;min-width:0}button[type=submit]{background:#e2ebff;color:#151c2d;font-weight:650}button[hidden],div[hidden]{display:none}output{font-variant-numeric:tabular-nums}p{margin:0}.row{display:flex;gap:8px;align-items:center}.row>input{flex:1}code{color:#f4f6fb}</style>
</head><body data-copied="${t.copied}" data-copy-error="${t.copyError}" data-browser="${t.browser}"><main><nav aria-label="Language"><a href="?lang=fa" lang="fa">فارسی</a><a href="?lang=en" lang="en">English</a><a href="?lang=ru" lang="ru">Русский</a></nav>
<h1>${t.title}</h1>${content}</main><script nonce="${nonce}">
if(window.TelegramWebviewProxy||window.TelegramWebviewProxyProto){document.querySelector("main").textContent=document.body.dataset.browser}
const card=document.getElementById("card");
const copyButton=document.getElementById("copy");
copyButton?.addEventListener("click",async()=>{const feedback=document.getElementById("copy-feedback");try{await navigator.clipboard.writeText(card.value);feedback.textContent=document.body.dataset.copied}catch{card.select();feedback.textContent=document.body.dataset.copyError}});
const quote=document.querySelector("[data-plan]");
if(quote){
 const hours=document.getElementById("hours"), selected=()=>quote.querySelector(':checked')?.value==="hours";
 const update=()=>{const extra=selected();document.getElementById("quantity").hidden=!extra;document.getElementById("amount").textContent=new Intl.NumberFormat(document.documentElement.lang).format(extra?Number(hours.value)*Number(quote.dataset.hour):Number(quote.dataset.plan))};
 quote.addEventListener("input",update);
 document.getElementById("less").addEventListener("click",()=>{hours.value=String(Math.max(1,Number(hours.value)-1));update()});
 document.getElementById("more").addEventListener("click",()=>{hours.value=String(Math.min(Number(hours.max),Number(hours.value)+1));update()});
 update();
}</script></body></html>`, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "referrer-policy": "same-origin", "x-content-type-options": "nosniff",
    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` } });
}

async function limitedForm(request: Request, limit: number): Promise<FormData> {
  const reader = request.body?.getReader();
  if (!reader) throw Error("FORM_REQUIRED");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.length;
    if (size > limit) { await reader.cancel(); throw Error("FORM_TOO_LARGE"); }
    chunks.push(chunk.value);
  }
  const buffer = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.length; }
  return new Response(buffer, { headers: { "content-type": request.headers.get("content-type") || "" } }).formData();
}

function fileType(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)) return "image/png";
  if (new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-") return "application/pdf";
}

async function telegram(env: Env, method: string, payload: object | FormData): Promise<void> {
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST", ...(payload instanceof FormData ? { body: payload } : {
      headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    }), signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok || !(await response.json() as { ok?: boolean }).ok) throw Error("TOMAN_TELEGRAM_UNAVAILABLE");
}

function statusMessage(t: Locale, status: string | null): string {
  return status === "pending" ? t.pending : status === "approved" ? t.approved :
    status === "rejected" ? t.rejected : status === "delivery_failed" ? t.failed : "";
}

export async function handleTomanWeb(request: Request, env: Env, owner: number): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== PATH) return null;
  const requested = url.searchParams.get("lang");
  const language = isLanguage(requested) ? requested : "fa";
  const t = copy[language];
  if (/Telegram|TgWebView/i.test(request.headers.get("user-agent") || "")) return page(language, `<p>${t.browser}</p>`, 403);
  const number = card(env);
  if (!number || !billingEnabled(env)) return page(language, `<p>${t.retry}</p>`, 503);
  const user = await session(request, env);
  if (request.method === "GET") {
    if (!user) return page(language, `<section><p>${t.loginHelp}</p><form method="post"><input type="hidden" name="op" value="login">
<label>${t.enter}<input name="code" required maxlength="52" dir="ltr" autocapitalize="off" autocomplete="off"></label>
<button type="submit">${t.login}</button></form></section>`);
    const status = await billingAction<Status>(env, user, { op: "toman-status" });
    const message = statusMessage(t, status.receipt);
    const form = status.receipt === "pending" ? "" : `<form method="post" enctype="multipart/form-data">
<input type="hidden" name="op" value="receipt"><div data-plan="${PLAN_TOMAN}" data-hour="${SUBTITLE_HOUR_TOMAN}">
<label><input type="radio" name="kind" value="plan" checked>${t.plan}</label>
${status.active ? `<label><input type="radio" name="kind" value="hours">${t.hours}</label>` : ""}
<div id="quantity" class="row" hidden><button type="button" id="less" aria-label="−">−</button>
<input id="hours" name="hours" type="number" min="1" max="${Math.floor(Number.MAX_SAFE_INTEGER / SUBTITLE_HOUR_TOMAN)}" value="1" aria-label="${t.hours}">
<button type="button" id="more" aria-label="+">+</button></div></div>
<p>${t.amount} · <output id="amount">${format(PLAN_TOMAN, language)}</output> ${t.toman}</p>
<label>${t.card}<span class="row"><input id="card" readonly value="${number}" dir="ltr"><button type="button" id="copy">${t.copy}</button></span></label>
<output id="copy-feedback" aria-live="polite"></output>
<label>${t.receipt}<input type="file" name="receipt" accept="image/jpeg,image/png,application/pdf" required></label>
<button type="submit">${t.submit}</button></form>`;
    return page(language, `<section>${message ? `<p role="status">${message}</p>` : ""}${form}</section>
<form method="post"><button name="op" value="logout">${t.logout}</button></form>`);
  }
  if (request.method !== "POST" || request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
  let form: FormData;
  try { form = await limitedForm(request, user ? FILE_LIMIT + 16_384 : 4096); }
  catch { return page(language, `<p>${t.invalid}</p><a href="?lang=${language}">${t.login}</a>`, 400); }
  const op = form.get("op");
  if (op === "logout") return redirect(language, "");
  if (op === "login") {
    const parsed = /^(\d{1,16})\.([a-f0-9]{32})$/.exec(String(form.get("code") || "").trim());
    if (parsed && Number.isSafeInteger(Number(parsed[1])) && Number(parsed[1]) > 0) {
      const verified = await billingAction<Reply>(env, Number(parsed[1]), { op: "toman-login-use", digest: await digest(parsed[2]) });
      if (verified.ok) {
        const body = `${parsed[1]}.${Math.floor(Date.now() / 1000) + SESSION_TIME}`;
        return redirect(language, body + "." + await signature(env, body));
      }
    }
    return page(language, `<p>${t.invalidCode}</p><a href="?lang=${language}">${t.login}</a>`, 400);
  }
  if (!user || op !== "receipt") return new Response(null, { status: 403 });
  const attachment = form.get("receipt");
  const bytes = attachment instanceof File && attachment.size <= FILE_LIMIT ? await attachment.arrayBuffer() : null;
  const type = bytes && fileType(new Uint8Array(bytes));
  if (!type || !bytes) return page(language, `<p>${t.invalid}</p><a href="?lang=${language}">${t.submit}</a>`, 400);
  const kind = form.get("kind");
  const hours = kind === "plan" ? 1 : Number(form.get("hours"));
  const receiptDigest = await digest(bytes);
  const submitted = await billingAction<Reply & { code?: string }>(env, user, {
    op: "toman-submit", id: id(), kind, hours, digest: receiptDigest,
  });
  if (!submitted.ok) return page(language, `<p>${submitted.code === "pending" ? t.duplicate : t.invalid}</p><a href="?lang=${language}">${t.login}</a>`, 409);
  try {
    const claim = await env.ADMIN_STATS?.getByName("toman-receipt-digests").fetch("https://billing/billing", {
      method: "POST", body: JSON.stringify({ op: "toman-claim-digest", digest: receiptDigest, userId: user }),
    });
    if (!claim?.ok) throw Error("TOMAN_RECEIPT_STORAGE_UNAVAILABLE");
    if (!(await claim.json() as Reply).ok) {
      await billingAction(env, user, { op: "toman-duplicate", id: submitted.id });
      return page(language, `<p>${t.duplicate}</p><a href="?lang=${language}">${t.login}</a>`, 409);
    }
  } catch {
    await billingAction(env, user, { op: "toman-failed", id: submitted.id });
    return redirect(language);
  }
  const ownerLanguage = await userLanguage(env, owner);
  const labels = copy[ownerLanguage];
  const notification = new FormData();
  notification.set("chat_id", String(owner));
  notification.set("caption", [labels.reviewTitle, `#${submitted.id}`, `Telegram ID · ${user}`,
    kind === "plan" ? labels.plan : `${hours} ${labels.hours}`, `${format(submitted.amount!, ownerLanguage)} ${labels.toman}`, labels.reviewHelp].join("\n"));
  const ext = type === "application/pdf" ? "pdf" : type === "image/png" ? "png" : "jpg";
  notification.set("document", new Blob([bytes], { type }), `receipt.${ext}`);
  notification.set("protect_content", "true");
  notification.set("reply_markup", JSON.stringify({ inline_keyboard: [[
    { text: labels.approve, callback_data: `tm:a:${user}:${submitted.id}` },
    { text: labels.reject, callback_data: `tm:r:${user}:${submitted.id}` },
  ]] }));
  try { await telegram(env, "sendDocument", notification); }
  catch { await billingAction(env, user, { op: "toman-failed", id: submitted.id }); }
  return redirect(language);
}

export async function handleTomanUpdate(env: Env, update: Update, owner: number): Promise<Response | null> {
  const callback = update.callback_query;
  const match = /^tm:([ar]):([1-9]\d{0,15}):([a-f0-9]{32})$/.exec(callback?.data || "");
  const t = copy[currentLanguage()];
  if (match && callback) {
    if (callback.from.id !== owner || callback.message?.chat.id !== owner) {
      await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: t.mainOnly, show_alert: true });
      return Response.json({ ok: true });
    }
    const user = Number(match[2]);
    const approve = match[1] === "a";
    const decision = await billingAction<Reply>(env, user, { op: approve ? "toman-approve" : "toman-reject", id: match[3] });
    const text = decision.ok ? approve ? t.approved : t.rejected : t.reviewed;
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text, show_alert: true });
    await telegram(env, "editMessageReplyMarkup", { chat_id: owner, message_id: callback.message.message_id,
      reply_markup: { inline_keyboard: [] } }).catch(() => {});
    if (decision.ok) {
      const labels = copy[await userLanguage(env, user)];
      await telegram(env, "sendMessage", { chat_id: user, text: approve ? labels.approved : labels.rejected }).catch(() => {});
    }
    return Response.json({ ok: true });
  }
  const message = update.message;
  if (!message?.from || message.chat.id !== message.from.id || !/^\/webcode(?:@[A-Za-z0-9_]+)?\s*$/i.test(message.text || "")) return null;
  if (!card(env) || !billingEnabled(env)) {
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: t.retry });
    return Response.json({ ok: true });
  }
  const code = id();
  await billingAction(env, message.from.id, { op: "toman-login-issue", digest: await digest(code) });
  const credential = `${message.from.id}.${code}`;
  await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `${t.code}\n${credential}`, protect_content: true,
    reply_markup: { inline_keyboard: [[{ text: t.codeCopy, copy_text: { text: credential } }]] } });
  return Response.json({ ok: true });
}
