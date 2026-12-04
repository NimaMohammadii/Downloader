import { isAdmin, type AdminStatsEnv } from "./admin";
import { instagramDmMembershipPrompt } from "./membership";
import { restrictionNotice, userRestriction } from "./restrictions";
import { instagramDmStartToken } from "./start-message";
import { localizePayload } from "./localization";

const ORIGIN = "https://downloader.vexaagent.workers.dev";
const WEBHOOK = "/instagram/dm/webhook";
const STORE = "/instagram-dm-store";
const TARGET_USERNAME = "vexasee.ai";
const PROFILE_URL = `https://www.instagram.com/${TARGET_USERNAME}/`;
const TOKEN_MS = 30 * 60_000;
const oid = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);
const tokenId = () => crypto.randomUUID().replace(/-/g, "");
const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

type SocialAccount = { _id: string; platform: string; username: string; profileId: string | { _id: string };
};
type Connection = { profileId: string; accountId: string; username: string };
export type InstagramDm = {
  accountId: string;
  senderId: string;
  conversationId: string;
  messageId: string;
  permalink?: string;
  attachments: { index: number; kind: "photo" | "video" | "unknown" }[];
};
type Pairing = { chatId?: number; token?: string; accountId?: string; senderId?: string; items?: InstagramDm[]; reply?: boolean };
export type InstagramDmEnv = Partial<AdminStatsEnv> & { BOT_TOKEN: string; ZERNIO_API?: string; WEBHOOK_SECRET?: string; MEMBERSHIP_CHANNEL?: string };
type QueueDm = (dm: InstagramDm, chatId: number, replyTo?: number) => Promise<void>;
type Media = { kind: "photo" | "video"; url: string; width: number; height: number; size: number | null };

async function store<T>(env: InstagramDmEnv, action: string, value: object = {}): Promise<T> {
  const response = await env.ADMIN_STATS?.getByName("instagram-dm").fetch("https://store" + STORE, {
    method: "POST", body: JSON.stringify({ ...value, action }),
  });
  if (!response?.ok) throw new Error("IG_DM_STORE");
  return response.json();
}

// A dedicated instance of the existing SQLite Durable Object handles OAuth and pairing.
export async function instagramDmStore(request: Request, storage: DurableObjectStorage): Promise<Response> {
  const input = await request.json() as { action: string; connection?: Connection; dm?: InstagramDm;
    token?: string; chatId?: number };
  const now = Date.now();
  if (input.action === "connection") return Response.json(await storage.get<Connection>("connection") ?? null);
  if (input.action === "use-existing" && input.connection) {
    await storage.put("connection", input.connection);
    return Response.json({ ok: true });
  }
  const sql = storage.sql;
  sql.exec(`CREATE TABLE IF NOT EXISTS ig_dm_pair (
    account TEXT NOT NULL, sender TEXT NOT NULL, token TEXT UNIQUE, expires INTEGER NOT NULL,
    chat INTEGER, replied INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (account, sender)
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS ig_dm_pending (
    account TEXT NOT NULL, sender TEXT NOT NULL, message TEXT NOT NULL, expires INTEGER NOT NULL,
    dm TEXT NOT NULL, PRIMARY KEY (account, sender, message)
  )`);
  sql.exec("CREATE INDEX IF NOT EXISTS ig_dm_pending_expiry ON ig_dm_pending(expires)");
  const active = await storage.get<Connection>("connection");
  return Response.json(storage.transactionSync((): Pairing => {
    sql.exec("DELETE FROM ig_dm_pending WHERE expires <= ?", now);
    if (input.action === "replied" && input.token) {
      sql.exec("UPDATE ig_dm_pair SET replied = 2 WHERE token = ?", input.token);
      return {};
    }
    if ((input.action === "pairing" || input.action === "pair") && input.token && input.chatId) {
      const row = sql.exec<{ account: string; sender: string; chat: number | null }>(
        "SELECT account,sender,chat FROM ig_dm_pair WHERE token = ? AND expires > ?", input.token, now).toArray()[0];
      if (!row || row.account !== active?.accountId || (row.chat !== null && row.chat !== input.chatId)) return {};
      if (input.action === "pairing") return { accountId: row.account, senderId: row.sender };
      sql.exec("UPDATE ig_dm_pair SET chat = ? WHERE account = ? AND sender = ?", input.chatId, row.account, row.sender);
      const items = sql.exec<{ dm: string }>("SELECT dm FROM ig_dm_pending WHERE account = ? AND sender = ? ORDER BY rowid",
        row.account, row.sender).toArray().map(row => JSON.parse(row.dm) as InstagramDm);
      return { chatId: input.chatId, items };
    }
    const dm = input.dm;
    if (input.action !== "receive" || !dm || dm.accountId !== active?.accountId) return {};
    const row = sql.exec<{ chat: number | null; token: string; expires: number; replied: number }>(
      "SELECT chat,token,expires,replied FROM ig_dm_pair WHERE account = ? AND sender = ?", dm.accountId, dm.senderId).toArray()[0];
    if (row?.chat) return { chatId: row.chat };
    const newToken = !row || row.expires <= now;
    const token = newToken ? tokenId() : row.token;
    if (newToken) sql.exec(`INSERT INTO ig_dm_pair(account,sender,token,expires) VALUES (?,?,?,?)
      ON CONFLICT(account,sender) DO UPDATE SET token = excluded.token, expires = excluded.expires, replied = 0`,
      dm.accountId, dm.senderId, token, now + TOKEN_MS);
    sql.exec("INSERT OR IGNORE INTO ig_dm_pending VALUES (?,?,?,?,?)",
      dm.accountId, dm.senderId, dm.messageId, now + TOKEN_MS, JSON.stringify(dm));
    return { token, reply: newToken || row.replied !== 2 };
  }));
}

async function api(env: InstagramDmEnv, path: string, options: RequestInit = {}): Promise<Response> {
  return fetch("https://zernio.com/api/v1" + path, { ...options, redirect: "manual", signal: AbortSignal.timeout(8000),
    headers: { authorization: `Bearer ${env.ZERNIO_API?.trim()}`, "content-type": "application/json", ...options.headers } });
}

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`IG_DM_ZERNIO_${response.status}`);
  return response.json();
}

async function instagramFollower(env: InstagramDmEnv, accountId: string, senderId: string): Promise<boolean | null> {
  if (!env.ZERNIO_API?.trim()) return null;
  try {
    const result = await json<{ isFollower?: boolean | null }>(await api(env,
      `/accounts/${encodeURIComponent(accountId)}/follow-status/${encodeURIComponent(senderId)}?refresh=true`));
    return typeof result.isFollower === "boolean" ? result.isFollower : null;
  } catch (error) {
    console.warn("Instagram DM follow check failed", {
      code: error instanceof Error && /^IG_DM_ZERNIO_\d{3}$/.test(error.message) ? error.message : "REQUEST_FAILED",
    });
    return null;
  }
}

const followButton = { type: "url", title: `Follow @${TARGET_USERNAME}`, url: PROFILE_URL };

async function replyToInstagramDm(env: InstagramDmEnv, dm: InstagramDm, message: string,
  buttons: { type: string; title: string; url: string }[], idempotencyKey?: string): Promise<void> {
  await json(await api(env, `/inbox/conversations/${encodeURIComponent(dm.conversationId)}/messages`, {
    method: "POST", headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : undefined,
    body: JSON.stringify({ accountId: dm.accountId, message, buttons }),
  }));
}

function followPrompt(follows: false | null): Record<string, unknown> {
  return follows === false ? {
    text: "اول @vexasee.ai رو فالو کن. بعد لینک اتصال رو دوباره باز کن یا پست رو دوباره در دایرکت بفرست.",
    reply_markup: { inline_keyboard: [[{ text: "باز کردن پیج اینستاگرام", url: PROFILE_URL }]] },
  } : {
    text: "فعلاً نتونستم فالو بودنت رو بررسی کنم. چند لحظه دیگه لینک اتصال رو دوباره باز کن یا پست رو دوباره در دایرکت بفرست.",
  };
}

async function webhookKey(env: InstagramDmEnv): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(env.ZERNIO_API!.trim()),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, encoder.encode(ORIGIN + WEBHOOK));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function verified(env: InstagramDmEnv, signature: string, body: ArrayBuffer): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/.test(signature)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(await webhookKey(env)),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, Uint8Array.from(signature.match(/../g)!, pair => parseInt(pair, 16)), body);
}

export async function instagramDmPanel(env: InstagramDmEnv, data: string, chatId: number, adminId: number) {
  if (data !== "admin:igdm" && data !== "admin:igdm:connect") return null;
  const back = [{ text: "بازگشت", callback_data: "admin:stats" }];
  const panel = (text: string, buttons: { text: string; url?: string; callback_data?: string }[] = []) => ({
    text, reply_markup: { inline_keyboard: buttons.length ? [buttons, back] : [back] },
  });
  if (!isAdmin(env, adminId) || chatId !== adminId) return panel("اتصال اینستاگرام را در چت خصوصی ربات باز کن.");
  if (!env.ZERNIO_API?.trim()) return panel("کلید API زرنیو برای دانلود از دایرکت تنظیم نشده است.");
  if (!env.WEBHOOK_SECRET) return panel("برای اتصال اینستاگرام، کلید خصوصی وب‌هوک تلگرام باید فعال باشد.");

  const connection = await store<Connection | null>(env, "connection");
  if (data === "admin:igdm" && connection) return panel(
    `دانلود از دایرکت برای @${connection.username} فعال است.`,
    [{ text: "بررسی اتصال اینستاگرام", callback_data: "admin:igdm:connect" }],
  );
  const accounts = await json<{ accounts: SocialAccount[] }>(await api(env, "/accounts?platform=instagram"));
  const matches = accounts.accounts.filter(account => account.platform === "instagram" && account.username?.toLowerCase() === TARGET_USERNAME);
  const existing = matches.find(account => account._id === connection?.accountId) ?? (matches.length === 1 ? matches[0] : undefined);
  if (!existing && matches.length > 1) return panel("چند اتصال برای @vexasee.ai پیدا شد. حساب موردنظر باید در زرنیو مشخص شود.");
  if (data === "admin:igdm" && existing) return panel("اتصال قبلی @vexasee.ai پیدا شد.",
    [{ text: "فعال‌کردن دانلود با اتصال موجود", callback_data: "admin:igdm:connect" }]);
  const existingProfile = typeof existing?.profileId === "string" ? existing.profileId : existing?.profileId?._id;
  if (existing && oid(existing._id) && oid(existingProfile)) {
    const current = { profileId: existingProfile, accountId: existing._id, username: existing.username };
    const health = await json<{ permissions?: { optional?: { scope: string; granted: boolean }[]; scopeAreas?: { messaging?: string } }; status?: string }>(
      await api(env, `/accounts/${existing._id}/health`));
    const canReadMessages = health.permissions?.scopeAreas?.messaging === "granted" ||
      health.permissions?.optional?.some(permission =>
        /^(?:instagram_business_manage_messages|instagram_manage_messages)$/.test(permission.scope) && permission.granted);
    if (canReadMessages && health.status !== "error") {
      await registerWebhook(env, current);
      await store(env, "use-existing", { connection: current });
      return panel(`دانلود از دایرکت برای @${current.username} فعال شد.`);
    }
    return panel("اتصال @vexasee.ai پیدا شد. وضعیت و مجوز پیام‌ها را در همان اتصال زرنیو بررسی کن.", [
      { text: "باز کردن حساب‌های زرنیو", url: "https://zernio.com/dashboard/accounts" },
    ]);
  }
  if (existing) throw new Error("IG_DM_ACCOUNT");
  return panel("@vexasee.ai در حساب‌های قابل‌دسترسی این کلید زرنیو پیدا نشد.");
}

async function registerWebhook(env: InstagramDmEnv, connection: Connection): Promise<void> {
  const hookUrl = ORIGIN + WEBHOOK;
  const { webhooks } = await json<{ webhooks: { _id: string; url: string }[] }>(await api(env, "/webhooks/settings"));
  const existing = webhooks.find(hook => hook.url === hookUrl);
  const body = JSON.stringify({ name: "Telegram Downloader Instagram DM", url: hookUrl, events: ["message.received"],
    secret: await webhookKey(env), isActive: true, profileIds: [connection.profileId], accountIds: [connection.accountId] });
  const registered = await api(env, existing ? `/webhooks/settings/${encodeURIComponent(existing._id)}` : "/webhooks/settings",
    { method: existing ? "PUT" : "POST", headers: { "idempotency-key": `downloader-ig-dm-${connection.accountId}` }, body });
  await json(registered);
}

function postUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const match = /https?:\/\/(?:www\.)?instagram\.com\/(p|reels?|tv)\/([A-Za-z0-9_-]{1,32})(?=[/\s?#.,!)]|$)/i.exec(value);
  if (match) return `https://www.instagram.com/${match[1].toLowerCase().replace(/^reels$/, "reel")}/${match[2]}/`;
}

type ZernioAttachment = { type?: string; originalType?: string; url?: string; payload?: { url?: string; permalink?: string } };
type DmEvent = { id?: string; event?: string; test?: boolean; metadata?: { standby?: boolean };
  account?: { accountId?: string }; message?: { platform?: string; direction?: string; text?: string; sender?: { id?: string };
    conversationId?: string; platformMessageId?: string; attachments?: ZernioAttachment[] } };
const opaque = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,768}$/.test(value) && value !== "." && value !== "..";

function getDm(event: DmEvent, accountId: string): InstagramDm | undefined {
  const message = event.message;
  if (event.test || event.event !== "message.received" || event.metadata?.standby || event.account?.accountId !== accountId ||
      message?.platform !== "instagram" || message.direction !== "incoming" || !opaque(message.sender?.id) ||
      !opaque(message.conversationId) || !opaque(message.platformMessageId)) return;
  const media = Array.isArray(message.attachments) ? message.attachments : [];
  const permalink = postUrl(message.text) || media.map(item => postUrl(item?.payload?.permalink) || postUrl(item?.payload?.url) || postUrl(item?.url)).find(Boolean);
  const attachments: InstagramDm["attachments"] = [];
  for (const [index, item] of media.entries()) {
    if (!item || /story/.test(item.originalType || item.type || "")) continue;
    const kind = item.type === "video" ? "video" : item.type === "image" ? "photo"
      : /^(ig_post|post|share|unsupported_type)$/.test(item.originalType || item.type || "") ? "unknown" : undefined;
    if (kind) attachments.push({ index, kind });
  }
  if (!permalink && !attachments.length) return;
  return { accountId, senderId: message.sender.id, conversationId: message.conversationId, messageId: message.platformMessageId, permalink, attachments };
}

function telegram(env: InstagramDmEnv, method: string, body?: object): Promise<Response> {
  return fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(6000) });
}

export async function instagramDmRequest(request: Request, env: InstagramDmEnv, queue: QueueDm): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== WEBHOOK) return null;
  if (!env.ZERNIO_API?.trim() || !env.WEBHOOK_SECRET) return new Response("Unavailable", { status: 503 });
  try {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const chunks: Uint8Array[] = [];
    let length = 0;
    const reader = request.body?.getReader();
    if (!reader) return new Response("Invalid webhook", { status: 400 });
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.length;
      if (length > 128_000) {
        await reader.cancel();
        return new Response("Webhook too large", { status: 413 });
      }
      chunks.push(chunk.value);
    }
    const body = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    if (!await verified(env, request.headers.get("x-zernio-signature") ?? "", body.buffer)) return new Response("Forbidden", { status: 403 });
    const event = JSON.parse(new TextDecoder().decode(body)) as DmEvent;
    const connection = await store<Connection | null>(env, "connection");
    const dm = connection && getDm(event, connection.accountId);
    if (!dm) return Response.json({ ok: true });
    const route = await store<Pairing>(env, "receive", { dm });
    if (route.chatId) await queue(dm, route.chatId);
    else if (route.token && route.reply) {
      const bot = await json<{ result: { username: string } }>(await telegram(env, "getMe"));
      if (!/^[A-Za-z0-9_]{5,32}$/.test(bot.result.username)) throw new Error("IG_DM_BOT");
      await replyToInstagramDm(env, dm,
        "Send Instagram posts and reels to Telegram\n\n1. Follow @vexasee.ai.\n2. Tap Connect Telegram, then tap Start in the bot.\n3. Share a post or reel in this chat. The bot will send the download to your Telegram chat.",
        [followButton, { type: "url", title: "Connect Telegram", url: `https://t.me/${bot.result.username}?start=igdm_${route.token}` }],
        `ig-dm-connect-${route.token}`);
      await store(env, "replied", { token: route.token });
    }
    return Response.json({ ok: true });
  } catch (error) {
    console.warn("Instagram DM request failed", { phase: "webhook",
      code: error instanceof Error && /^IG_DM_[A-Z0-9_]+$/.test(error.message) ? error.message : "REQUEST_FAILED" });
    return new Response("Instagram DM integration temporarily unavailable.", { status: 503, headers });
  }
}

export async function instagramDmStart(env: InstagramDmEnv, message: { text?: string; chat: { id: number }; from?: { id: number };
    message_id: number }, queue: QueueDm): Promise<Response | null> {
  const token = instagramDmStartToken(message.text);
  if (!token) return null;
  const chatId = message.chat.id;
  if (!env.ZERNIO_API?.trim() || !env.WEBHOOK_SECRET || chatId <= 0 || !Number.isSafeInteger(chatId) || chatId !== message.from?.id)
    return Response.json({ ok: true });
  const pairing = await store<Pairing>(env, "pairing", { token, chatId });
  if (pairing.accountId && pairing.senderId) {
    const follows = await instagramFollower(env, pairing.accountId, pairing.senderId);
    if (follows !== true) {
      await telegram(env, "sendMessage", localizePayload({ chat_id: chatId, ...followPrompt(follows) }));
      return Response.json({ ok: true });
    }
  }
  const route = pairing.accountId && pairing.senderId ? await store<Pairing>(env, "pair", { token, chatId }) : {};
  const items = route.items ?? [];
  for (const dm of items) await queue(dm, chatId, message.message_id);
  if (!items.length) await telegram(env, "sendMessage", { chat_id: chatId, text: route.chatId
    ? "اینستاگرام و تلگرام وصل‌اند. پست را دوباره در دایرکت بفرست."
    : "این لینک معتبر نیست یا منقضی شده. پست را دوباره در دایرکت بفرست." });
  return Response.json({ ok: true });
}

export async function instagramDmDeliveryGate(env: InstagramDmEnv, userId: number, dm: InstagramDm): Promise<Record<string, unknown> | null> {
  const restriction = await userRestriction(env, userId);
  if (restriction.restricted) return restrictionNotice(restriction);
  const connection = await store<Connection | null>(env, "connection");
  if (connection?.accountId !== dm.accountId) return followPrompt(null);
  const follows = await instagramFollower(env, dm.accountId, dm.senderId);
  if (follows !== true) {
    if (follows === false) await replyToInstagramDm(env, dm,
      "Follow @vexasee.ai to use downloads from this chat. Once you've followed, share the post or reel here again.",
      [followButton]).catch(() => console.warn("Instagram DM follow prompt unavailable"));
    return followPrompt(follows);
  }
  return instagramDmMembershipPrompt(env, userId);
}

export async function resolveInstagramDm(env: InstagramDmEnv, dm: InstagramDm): Promise<Media[]> {
  const connection = await store<Connection | null>(env, "connection");
  if (connection?.accountId !== dm.accountId || !env.ZERNIO_API?.trim()) return [];
  const media: Media[] = [];
  for (const attachment of dm.attachments) {
    const path = `/inbox/conversations/${encodeURIComponent(dm.conversationId)}/messages/${encodeURIComponent(dm.messageId)}/attachments/${attachment.index}`;
    const query = new URLSearchParams({ accountId: dm.accountId, format: "redirect" });
    const response = await api(env, path + "?" + query);
    const location = response.headers.get("location");
    if (response.status !== 302 || !location) throw new Error("IG_DM_ATTACHMENT");
    const url = new URL(location);
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        !/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/i.test(url.hostname)) throw new Error("IG_DM_MEDIA_URL");
    const head = await fetch(url.href, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000) }).catch(() => null);
    const mime = head?.headers.get("content-type") || "";
    const kind = /^video\//i.test(mime) ? "video" : /^image\//i.test(mime) ? "photo" : attachment.kind;
    if (kind === "unknown") throw new Error("IG_DM_MEDIA_TYPE");
    const size = Number(head?.ok ? head.headers.get("content-length") : null);
    media.push({ kind, url: url.href, width: 0, height: 0, size: Number.isSafeInteger(size) && size > 0 ? size : null });
  }
  return media;
}
