import { isAdmin, type AdminStatsEnv } from "./admin";
import { instagramDmMembershipPrompt } from "./membership";
import { restrictionNotice, userRestriction } from "./restrictions";
import { instagramDmStartToken } from "./start-message";
import { currentLanguage, localizePayload } from "./localization";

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
type Pairing = { chatId?: number; token?: string; accountId?: string; senderId?: string; items?: InstagramDm[]; reply?: boolean;
  linked?: boolean; recorded?: boolean; changing?: boolean; changeRequired?: boolean; replaced?: boolean };
type ActivationStats = { confirmed: number; connected: number; unconfirmed: number };
type ActivationLink = { sender: string; chat: number; cursor: number };
const ACTIVATION_BATCH = 5;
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
    token?: string; chatId?: number; requiresChange?: boolean; accountId?: string; after?: number; links?: ActivationLink[] };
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
  sql.exec("CREATE INDEX IF NOT EXISTS ig_dm_pair_chat ON ig_dm_pair(chat)");
  sql.exec("CREATE TABLE IF NOT EXISTS ig_dm_change (chat INTEGER PRIMARY KEY, expires INTEGER NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS ig_dm_verified_activation (chat INTEGER PRIMARY KEY)");
  const active = await storage.get<Connection>("connection");
  return Response.json(storage.transactionSync(() => {
    if (input.action === "activation-stats" || input.action === "activation-candidates" || input.action === "activation-verify") {
      if (!active || active.accountId !== input.accountId) return null;
      if (input.action === "activation-candidates") return sql.exec<ActivationLink>(
        `SELECT p.sender,p.chat,p.rowid AS cursor FROM ig_dm_pair p
         LEFT JOIN ig_dm_verified_activation a ON a.chat=p.chat
         WHERE p.account=? AND p.chat>0 AND a.chat IS NULL AND p.rowid>? ORDER BY p.rowid LIMIT ?`,
        active.accountId, input.after ?? 0, ACTIVATION_BATCH + 1).toArray();
      if (input.action === "activation-verify") {
        for (const link of input.links ?? []) {
          sql.exec(`INSERT OR IGNORE INTO ig_dm_verified_activation(chat)
            SELECT chat FROM ig_dm_pair WHERE account=? AND sender=? AND chat=?`, active.accountId, link.sender, link.chat);
        }
        return { ok: true };
      }
      return sql.exec<ActivationStats>(
        `SELECT (SELECT COUNT(*) FROM ig_dm_verified_activation) AS confirmed,
          COUNT(DISTINCT CASE WHEN a.chat IS NOT NULL THEN p.chat END) AS connected,
          COUNT(DISTINCT CASE WHEN a.chat IS NULL THEN p.chat END) AS unconfirmed
         FROM ig_dm_pair p LEFT JOIN ig_dm_verified_activation a ON a.chat=p.chat
         WHERE p.account=? AND p.chat>0`, active.accountId).toArray()[0];
    }
    sql.exec("DELETE FROM ig_dm_pending WHERE expires <= ?", now);
    const chat = input.chatId;
    if (chat && ["status", "change", "cancel-change", "disconnect", "linked"].includes(input.action)) {
      if (input.action === "linked") {
        const row = active && input.dm?.accountId === active.accountId && sql.exec<{ recorded: number }>(
          `SELECT a.chat IS NOT NULL AS recorded FROM ig_dm_pair p LEFT JOIN ig_dm_verified_activation a ON a.chat=p.chat
           WHERE p.account=? AND p.sender=? AND p.chat=?`, active.accountId, input.dm.senderId, chat).toArray()[0];
        return { linked: Boolean(row), recorded: Boolean(row && row.recorded) };
      }
      if (input.action === "disconnect") {
        removeLinks(chat);
        sql.exec("DELETE FROM ig_dm_change WHERE chat = ?", chat);
        return { linked: false };
      }
      const links = active ? sql.exec<{ sender: string }>(
        "SELECT sender FROM ig_dm_pair WHERE account = ? AND chat = ? LIMIT 2", active.accountId, chat).toArray() : [];
      if (input.action === "change" && links.length) {
        sql.exec("DELETE FROM ig_dm_change WHERE expires <= ?", now);
        sql.exec("INSERT INTO ig_dm_change(chat,expires) VALUES (?,?) ON CONFLICT(chat) DO UPDATE SET expires = excluded.expires", chat, now + TOKEN_MS);
      }
      if (input.action === "cancel-change") sql.exec("DELETE FROM ig_dm_change WHERE chat = ?", chat);
      return { linked: Boolean(links.length), changing: links.length > 0 && canChange(chat),
        ...(links.length === 1 ? { accountId: active?.accountId, senderId: links[0].sender } : {}) };
    }
    if (input.action === "replied" && input.token) {
      sql.exec("UPDATE ig_dm_pair SET replied = 2 WHERE token = ?", input.token);
      return {};
    }
    if ((input.action === "pairing" || input.action === "pair") && input.token && chat) {
      const row = sql.exec<{ account: string; sender: string; chat: number | null }>(
        "SELECT account,sender,chat FROM ig_dm_pair WHERE token = ? AND expires > ?", input.token, now).toArray()[0];
      if (!row || row.account !== active?.accountId || (row.chat !== null && row.chat !== chat)) return {};
      const replacing = row.chat === null && sql.exec("SELECT 1 FROM ig_dm_pair WHERE account = ? AND chat = ? LIMIT 1", row.account, chat).toArray().length > 0;
      if (row.chat === null && (replacing || input.requiresChange) && !canChange(chat)) return { changeRequired: true };
      if (input.action === "pairing") return { accountId: row.account, senderId: row.sender, replaced: replacing };
      if (replacing) removeLinks(chat);
      if (row.chat === null) sql.exec("DELETE FROM ig_dm_change WHERE chat = ?", chat);
      sql.exec("UPDATE ig_dm_pair SET chat = ? WHERE account = ? AND sender = ?", chat, row.account, row.sender);
      // The private Start handler only commits a pairing after a successful follow check.
      sql.exec("INSERT OR IGNORE INTO ig_dm_verified_activation(chat) VALUES (?)", chat);
      const items = sql.exec<{ dm: string }>("SELECT dm FROM ig_dm_pending WHERE account = ? AND sender = ? ORDER BY rowid",
        row.account, row.sender).toArray().map(row => JSON.parse(row.dm) as InstagramDm);
      return { chatId: chat, items, replaced: replacing };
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

  function canChange(chat: number): boolean {
    return sql.exec("SELECT 1 FROM ig_dm_change WHERE chat = ? AND expires > ?", chat, now).toArray().length > 0;
  }

  function removeLinks(chat: number): void {
    sql.exec(`DELETE FROM ig_dm_pending WHERE EXISTS (
      SELECT 1 FROM ig_dm_pair WHERE chat = ? AND account = ig_dm_pending.account AND sender = ig_dm_pending.sender
    )`, chat);
    sql.exec("DELETE FROM ig_dm_pair WHERE chat = ?", chat);
  }
}

async function api(env: InstagramDmEnv, path: string, options: RequestInit = {}): Promise<Response> {
  return fetch("https://zernio.com/api/v1" + path, { ...options, redirect: "manual", signal: AbortSignal.timeout(8000),
    headers: { authorization: `Bearer ${env.ZERNIO_API?.trim()}`, "content-type": "application/json", ...options.headers } });
}

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`IG_DM_ZERNIO_${response.status}`);
  return response.json();
}

async function instagramProfile(env: InstagramDmEnv, accountId: string, senderId: string, refresh = true):
  Promise<{ follows: boolean | null; username?: string }> {
  if (!env.ZERNIO_API?.trim()) return { follows: null };
  try {
    const result = await json<{ isFollower?: boolean | null; username?: string }>(await api(env,
      `/accounts/${encodeURIComponent(accountId)}/follow-status/${encodeURIComponent(senderId)}?refresh=${refresh}`));
    return { follows: typeof result.isFollower === "boolean" ? result.isFollower : null,
      username: typeof result.username === "string" && /^[A-Za-z0-9._]{1,30}$/.test(result.username) ? result.username : undefined };
  } catch (error) {
    console.warn("Instagram DM follow check failed", {
      code: error instanceof Error && /^IG_DM_ZERNIO_\d{3}$/.test(error.message) ? error.message : "REQUEST_FAILED",
    });
    return { follows: null };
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
  const statistics = /^admin:igdm:stats(?::(\d{1,15}))?$/.exec(data);
  if (data !== "admin:igdm" && data !== "admin:igdm:connect" && !statistics) return null;
  const back = [{ text: "بازگشت", callback_data: "admin:stats" }];
  const panel = (text: string, buttons: { text: string; url?: string; callback_data?: string }[] = [],
    bottom = back) => ({
    text, reply_markup: { inline_keyboard: [...buttons.map(button => [button]), bottom] },
  });
  if (!isAdmin(env, adminId) || chatId !== adminId) return panel("اتصال اینستاگرام را در چت خصوصی ربات باز کن.");
  if (!env.ZERNIO_API?.trim()) return panel("کلید API زرنیو برای دانلود از دایرکت تنظیم نشده است.");
  if (!env.WEBHOOK_SECRET) return panel("برای اتصال اینستاگرام، کلید خصوصی وب‌هوک تلگرام باید فعال باشد.");

  const connection = await store<Connection | null>(env, "connection");
  if (statistics) {
    const returnToInstagram = [{ text: "بازگشت", callback_data: "admin:igdm" }];
    if (!connection) return panel("هنوز اتصال دانلود دایرکت راه‌اندازی نشده است.", [], returnToInstagram);
    const accountId = connection.accountId;
    const after = Number(statistics[1] ?? 0);
    const candidates = await store<ActivationLink[] | null>(env, "activation-candidates", { accountId, after });
    const batch = candidates?.slice(0, ACTIVATION_BATCH) ?? [];
    const results = await Promise.all(batch.map(link => instagramProfile(env, accountId, link.sender)));
    const links = batch.filter((_, index) => results[index].follows === true);
    if (links.length) await store(env, "activation-verify", { accountId, links });
    const counts = await store<ActivationStats | null>(env, "activation-stats", { accountId });
    if (!counts) return panel("اتصال پیج تغییر کرد. آمار را دوباره باز کن.", [], returnToInstagram);
    const format = new Intl.NumberFormat(currentLanguage());
    const text = [
      `👥 آمار فعال‌سازی دانلود از دایرکت @${connection.username}`,
      "",
      `فعال‌سازی با فالو تأییدشده تا امروز · ${format.format(counts.confirmed)} نفر`,
      `از همین کاربران، هنوز متصل به تلگرام · ${format.format(counts.connected)} نفر`,
      `متصل به تلگرام، بدون تأیید ثبت‌شده · ${format.format(counts.unconfirmed)} نفر`,
      "",
      "هر حساب تلگرام یک بار شمرده می‌شود. عدد اول تجمعی است و قطع اتصال آن را کم نمی‌کند.",
      ...(counts.unconfirmed ? ["اتصال‌های قبلی فقط پس از تأیید فالو در عدد اول می‌آیند."] : []),
    ].join("\n");
    const next = candidates && candidates.length > batch.length ? batch.at(-1)?.cursor : undefined;
    return panel(text, [{
      text: next ? "ادامهٔ بررسی اتصال‌های قبلی" : "🔄 بروزرسانی آمار",
      callback_data: next ? `admin:igdm:stats:${next}` : "admin:igdm:stats",
    }], returnToInstagram);
  }
  if (data === "admin:igdm" && connection) return panel(
    `دانلود از دایرکت برای @${connection.username} فعال است.`,
    [{ text: "👥 آمار فعال‌سازی", callback_data: "admin:igdm:stats" },
      { text: "بررسی اتصال اینستاگرام", callback_data: "admin:igdm:connect" }],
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

const managementCopy = {
  fa: {
    title: "اتصال اینستاگرام", connected: "حساب اینستاگرامت وصله.", guide: "از حسابی که می‌خوای وصل کنی، پیج @vexasee.ai رو فالو کن و یه پست یا ریل براش بفرست. توی دایرکت روی Connect Telegram بزن و همین‌جا Start رو بزن.",
    switchGuide: "تا ۳۰ دقیقه فرصت داری حساب جدید رو وصل کنی. همین که وصل شد، حساب قبلی قطع می‌شه.",
    change: "تغییر حساب", cancel: "لغو تغییر", disconnect: "قطع اتصال", confirm: "آره، قطعش کن", back: "‹ برگشت",
    confirmText: "اتصال اینستاگرام به تلگرامت قطع بشه؟ برای دانلود از دایرکت باید دوباره وصلش کنی.",
    disconnected: "اتصال اینستاگرامت قطع شد.", replaced: "حساب جدید اینستاگرامت وصل شد.", open: "باز کردن پیج اینستاگرام",
    needsChange: "برای وصل کردن یه حساب دیگه، اول /instagram رو بزن و «تغییر حساب» رو انتخاب کن.",
    connect: "اتصال حساب", noLink: "حساب اینستاگرامی به تلگرامت وصل نیست.",
    expired: "این لینک معتبر نیست یا منقضی شده. پست رو دوباره توی دایرکت بفرست.",
    linked: "اینستاگرام و تلگرامت وصل شدن. حالا پست یا ریل رو توی دایرکت بفرست.",
  },
  en: {
    title: "Instagram connection", connected: "Your Instagram account is connected.", guide: "From the account you want to connect, follow @vexasee.ai and send it a post or reel. Tap Connect Telegram in Instagram, then tap Start here.",
    switchGuide: "You have 30 minutes to connect the new account. Your current account stays connected until the switch is complete.",
    change: "Change account", cancel: "Cancel change", disconnect: "Disconnect", confirm: "Yes, disconnect", back: "‹ Back",
    confirmText: "Disconnect Instagram from this Telegram chat? You can connect it again to download from Instagram Direct.",
    disconnected: "Your Instagram account was disconnected.", replaced: "Your new Instagram account is connected.", open: "Open Instagram profile",
    needsChange: "To connect a different account, send /instagram and choose Change account first.",
    connect: "Connect account", noLink: "No Instagram account is connected to this Telegram chat.",
    expired: "This link is invalid or has expired. Share the post in Instagram Direct again.",
    linked: "Instagram and Telegram are connected. Send a post or reel in Instagram Direct to download it.",
  },
  ru: {
    title: "Подключение Instagram", connected: "Твой аккаунт Instagram подключён.", guide: "С аккаунта, который хочешь подключить, подпишись на @vexasee.ai и отправь пост или рилс. Нажми Connect Telegram в Instagram, а затем Start здесь.",
    switchGuide: "На подключение нового аккаунта есть 30 минут. Текущий аккаунт останется подключённым до завершения смены.",
    change: "Сменить аккаунт", cancel: "Отменить смену", disconnect: "Отключить", confirm: "Да, отключить", back: "‹ Назад",
    confirmText: "Отключить Instagram от этого чата в Telegram? Для скачивания из Instagram Direct его можно подключить снова.",
    disconnected: "Твой аккаунт Instagram отключён.", replaced: "Твой новый аккаунт Instagram подключён.", open: "Открыть профиль Instagram",
    needsChange: "Чтобы подключить другой аккаунт, сначала отправь /instagram и выбери «Сменить аккаунт».",
    connect: "Подключить аккаунт", noLink: "К этому чату в Telegram не подключён аккаунт Instagram.",
    expired: "Ссылка недействительна или устарела. Отправь пост в Instagram Direct ещё раз.",
    linked: "Instagram и Telegram подключены. Отправь пост или рилс в Instagram Direct, чтобы скачать его.",
  },
} as const;

type InstagramTelegramUpdate = {
  message?: { text?: string; from?: { id: number }; chat: { id: number } };
  callback_query?: { id: string; data?: string; from: { id: number }; message?: { message_id: number; chat: { id: number } } };
};

export async function instagramDmManagement(env: InstagramDmEnv, update: InstagramTelegramUpdate): Promise<Response | null> {
  const callback = update.callback_query;
  const action = /^igconnect:(status|connect|change|cancel-change|confirm|disconnect)$/.exec(callback?.data || "")?.[1];
  if (!action && !/^\/instagram(?:@[A-Za-z0-9_]+)?$/i.test(update.message?.text?.trim() || "")) return null;
  const actor = callback?.from.id ?? update.message?.from?.id;
  const chat = callback?.message?.chat.id ?? update.message?.chat.id;
  if (callback) await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
  if (!chat || chat <= 0 || chat !== actor) return Response.json({ ok: true });

  const copy = managementCopy[currentLanguage()];
  const state = await store<Pairing>(env, action === "change" || action === "cancel-change" || action === "disconnect" ? action : "status", { chatId: chat });
  const button = (text: string, target: string) => ({ text, callback_data: `igconnect:${target}` });
  const open = { text: copy.open, url: PROFILE_URL };
  const back = button(copy.back, "status");
  let detail: string;
  let rows: { text: string; callback_data?: string; url?: string }[][];
  if (action === "confirm" && state.linked) {
    detail = copy.confirmText;
    rows = [[button(copy.confirm, "disconnect")], [back]];
  } else if (action === "disconnect") {
    detail = copy.disconnected;
    rows = [[button(copy.connect, "connect")]];
  } else if (state.changing) {
    detail = `${copy.guide}\n\n${copy.switchGuide}`;
    rows = [[open], [button(copy.cancel, "cancel-change")]];
  } else if (state.linked) {
    const profile = state.accountId && state.senderId ? await instagramProfile(env, state.accountId, state.senderId, false) : undefined;
    detail = profile?.username ? `${copy.connected}\n@${profile.username}` : copy.connected;
    rows = [[button(copy.change, "change")], [button(copy.disconnect, "confirm")]];
  } else {
    detail = `${copy.noLink}\n\n${copy.guide}`;
    rows = [[open]];
  }
  await telegram(env, callback ? "editMessageText" : "sendMessage", {
    chat_id: chat, ...(callback?.message ? { message_id: callback.message.message_id } : {}),
    text: `${copy.title}\n\n${detail}`, entities: [{ type: "bold", offset: 0, length: copy.title.length }],
    reply_markup: { inline_keyboard: rows },
  });
  return Response.json({ ok: true });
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
    const { follows } = await instagramProfile(env, pairing.accountId, pairing.senderId);
    if (follows !== true) {
      await telegram(env, "sendMessage", localizePayload({ chat_id: chatId, ...followPrompt(follows) }));
      return Response.json({ ok: true });
    }
  }
  const route = pairing.accountId && pairing.senderId
    ? await store<Pairing>(env, "pair", { token, chatId, ...(pairing.replaced ? { requiresChange: true } : {}) }) : {};
  const items = route.items ?? [];
  const copy = managementCopy[currentLanguage()];
  if (route.replaced || !items.length) await telegram(env, "sendMessage", { chat_id: chatId, text:
    route.replaced ? copy.replaced : route.chatId ? copy.linked :
      pairing.changeRequired || route.changeRequired ? copy.needsChange : copy.expired });
  for (const dm of items) await queue(dm, chatId, message.message_id);
  return Response.json({ ok: true });
}

export async function instagramDmDeliveryGate(env: InstagramDmEnv, userId: number, dm: InstagramDm): Promise<Record<string, unknown> | null> {
  const restriction = await userRestriction(env, userId);
  if (restriction.restricted) return restrictionNotice(restriction);
  const link = await store<Pairing>(env, "linked", { dm, chatId: userId });
  if (!link.linked) return { text: managementCopy[currentLanguage()].noLink };
  const { follows } = await instagramProfile(env, dm.accountId, dm.senderId);
  if (follows !== true) {
    if (follows === false) await replyToInstagramDm(env, dm,
      "Follow @vexasee.ai to use downloads from this chat. Once you've followed, share the post or reel here again.",
      [followButton]).catch(() => console.warn("Instagram DM follow prompt unavailable"));
    return followPrompt(follows);
  }
  if (!link.recorded) await store(env, "activation-verify", { accountId: dm.accountId, links: [{ sender: dm.senderId, chat: userId }] })
    .catch(() => console.warn("Instagram DM activation recording unavailable"));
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
