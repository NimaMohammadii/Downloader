import { sendWithinAllowance } from "./billing";
import { currentLanguage } from "./localization";
import { instagramSubtitleEntry } from "./youtube-subtitles";
import { instagramFileCacheKey, instagramPostCacheKey, telegramPostCache, type CachedTelegramPost } from "./telegram-file-cache";
import { telegramMediaBytes, recordMediaDelivery, telegramCustomEmoji, telegramTextMotion, telegramFileCache, recordDownload, recordSuccessfulDelivery, type AdminStatsEnv } from "./admin";

type Env = Partial<AdminStatsEnv> & {
  BOT_TOKEN: string;
  WEBHOOK_SECRET?: string;
  INSTAGRAM_SESSIONID?: string;
  INSTAGRAM_CSRFTOKEN?: string;
  INSTAGRAM_DS_USER_ID?: string;
  INSTAGRAM_MID?: string;
  INSTAGRAM_IG_DID?: string;
  BRIGHTDATA_API_KEY?: string;
  recordBrightDataExtraction?: () => Promise<void>;
  INSTAGRAM_POST_PROVIDER?: "apify" | "brightdata";
  APIFY_API_TOKEN?: string;
  queueInstagramPost?: (post: Omit<InstagramPostUpload, "media" | "statusMessageId">) => Promise<void>;
  uploadInstagramPost?: (post: InstagramPostUpload) => Promise<void>;
};

type TelegramMessage = {
  message_id: number;
  from?: { id: number };
  chat: { id: number };
  text?: string;
  caption?: string;
  video?: { file_id: string; file_size?: number };
  photo?: { file_id: string; file_size?: number }[];
};

type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
};

type TelegramApiResponse<T> = {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
};

class TelegramApiError extends Error {
  constructor(message: string, readonly code: number) { super(message); }
}

function acknowledgeKickedChat(error: unknown): boolean {
  if (!(error instanceof TelegramApiError) || error.code !== 403 ||
      !/bot was kicked from (?:the )?(?:supergroup|group|channel) chat/i.test(error.message)) return false;
  console.warn("telegram chat unavailable", { code: error.code, reason: "bot_kicked" });
  return true;
}

type InstagramThrottle = {
  source: "http" | "graphql" | "api" | "feedback";
  httpStatus: number;
  endpoint: string;
  retryAfterSeconds?: number;
  graphqlCode?: number;
};

class InstagramThrottleError extends Error {
  constructor(readonly throttle: InstagramThrottle, message = "INSTAGRAM_RATE_LIMIT_429") { super(message); }
}

function instagramThrottle(response: Response, url: string, source: InstagramThrottle["source"]): InstagramThrottle {
  const info: InstagramThrottle = { source, httpStatus: response.status, endpoint: new URL(url).pathname };
  const value = response.headers.get("retry-after")?.trim();
  if (value) {
    const seconds = /^\d+$/.test(value) ? Number(value)
      : /[a-z]/i.test(value) ? Math.max(0, Math.ceil((Date.parse(value) - Date.now()) / 1000)) : NaN;
    if (Number.isSafeInteger(seconds) && seconds >= 0) info.retryAfterSeconds = seconds;
  }
  return info;
}

type InstagramTarget =
  | { kind: "post"; url: string; shortcode: string }
  | { kind: "story"; url: string; username: string; storyId: string | null }
  | { kind: "highlight"; url: string; highlightId: string };

type MediaKind = "video" | "photo";

type MediaCandidate = {
  kind: MediaKind;
  url: string;
  width: number;
  height: number;
};

type ResolvedMedia = MediaCandidate & { size: number | null };
export type InstagramPostUpload = {
  shortcode: string;
  storyId?: string;
  url: string;
  chatId: number;
  requestMessageId: number;
  userId: number;
  statusMessageId: number;
  media: ResolvedMedia[];
};
type CookieJar = Map<string, string>;

export type InstagramProfilePost = { shortcode: string; storyId?: string; url: string; groups: MediaCandidate[][] };

// Use the logged-in web profile query used by Instaloader's get_posts(). Each
// Workflow step reads one page; security failures retain the existing classifier.
export async function instagramProfilePage(username: string, after: string | null, env: Env): Promise<{
  posts: InstagramProfilePost[]; next: string | null;
}> {
  if (!/^[A-Za-z0-9_.]{1,30}$/.test(username)) throw new Error("INSTAGRAM_PROFILE_INVALID");
  const jar = secretCookies(env);
  if (!jar.get("sessionid")) throw new Error("INSTAGRAM_SESSION_LOGIN_REQUIRED");
  const referer = `https://www.instagram.com/${username}/`;
  const headers = webHeaders(jar, referer);
  headers.set("origin", "https://www.instagram.com");
  headers.set("content-type", "application/x-www-form-urlencoded");
  const variables = { data: { count: 12, include_reel_media_seen_timestamp: true,
    include_relationship_info: true, latest_besties_reel_media: true, latest_reel_media: true },
    first: 12, ...(after ? { after } : {}), include_multi_captions: true, username,
    __relay_internal__pv__PolarisMultiCaptionCarouselEnabledrelayprovider: true,
    __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: false,
    __relay_internal__pv__PolarisReelsRecoDebugOverlayEnabledrelayprovider: false };
  const body = new URLSearchParams({ doc_id: "28975909992013618", variables: JSON.stringify(variables) });
  const { data } = await fetchJson("https://www.instagram.com/graphql/query", headers, jar,
    { method: "POST", body: body.toString() });
  const feed = data?.data?.xdt_api__v1__feed__user_timeline_graphql_connection;
  if (!Array.isArray(feed?.edges) || typeof feed?.page_info?.has_next_page !== "boolean") {
    throw new Error("INSTAGRAM_PROFILE_UNAVAILABLE");
  }
  const posts: InstagramProfilePost[] = [];
  for (const edge of feed.edges) {
    const item = edge?.node;
    const shortcode = String(item?.code || item?.shortcode || "");
    if (!/^[A-Za-z0-9_-]{1,20}$/.test(shortcode)) throw new Error("INSTAGRAM_PROFILE_UNAVAILABLE");
    const nodes = Array.isArray(item?.carousel_media) ? item.carousel_media : [item];
    const groups = candidatesFromProduct(item);
    const incomplete = groups.length !== nodes.length || nodes.some((node: any) =>
      (node?.media_type === 2 || node?.is_video === true) && !node?.video_versions?.length && !node?.video_url);
    posts.push({ shortcode, url: `https://www.instagram.com/p/${shortcode}/`, groups: incomplete ? [] : groups });
  }
  const next = feed.page_info.has_next_page ? feed.page_info.end_cursor : null;
  if (next !== null && (typeof next !== "string" || !next || next.length > 4096 || next === after)) {
    throw new Error("INSTAGRAM_PROFILE_PAGINATION");
  }
  return { posts, next };
}

export async function instagramProfilePostMedia(post: InstagramProfilePost, env: Env): Promise<ResolvedMedia[]> {
  const groups = post.groups.length ? post.groups : await resolvePost({ kind: "post", url: post.url, shortcode: post.shortcode });
  if (!groups.length || groups.length > 20) throw new Error("INSTAGRAM_NO_MEDIA");
  const media: ResolvedMedia[] = [];
  for (const group of groups) media.push(await chooseCandidate(group, true));
  return media;
}

export function instagramProfileErrorText(error: unknown): string {
  const detail = error instanceof Error ? error.message : "INSTAGRAM_PROFILE_UNAVAILABLE";
  if (/^INSTAGRAM_PROFILE_/.test(detail)) return "❌ فهرست پست‌های این حساب کامل دریافت نشد؛ وجود حساب و دسترسی نشست متصل به آن را بررسی کن.";
  return friendlyError(detail.replace(/^INSTAGRAM_(CHALLENGE_REQUIRED|CONSENT_REQUIRED|LOGIN_REQUIRED)/, "INSTAGRAM_SESSION_$1"),
    error instanceof InstagramThrottleError ? error.throttle : undefined);
}

const BASE_URL = "https://downloader.vexaagent.workers.dev";
const WEB_APP_ID = "936619743392459";
const IOS_APP_ID = "124024574287414";
const POST_WEB_INFO_DOC_ID = "27128499623469141";
const BRIGHTDATA_POST_DATASET = "gd_lk5ns7kz21pck8jpis";
const BRIGHTDATA_REEL_DATASET = "gd_lyclm20il4r5helnj";
const STORY_GRAPHQL_DOC_ID = "25317500907894419";
const IG_WWW_CLAIM_STATE_KEY = "__ig_www_claim";
const MEDIA_LINK_TTL_SECONDS = 10 * 60;
const TELEGRAM_VIDEO_URL_LIMIT = 19_000_000;
const TELEGRAM_VIDEO_UPLOAD_LIMIT = 2_000_000_000;
const TELEGRAM_PHOTO_URL_LIMIT = 4_800_000;
const IG_SHORTCODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

const WEB_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
const IOS_UA =
  "Instagram 361.0.0.35.82 (iPad13,8; iOS 18_0; en_US; en-US; scale=2.00; 2048x2732; 674117118) AppleWebKit/420+";

async function telegramCall<T = unknown>(
  token: string,
  method: string,
  payload: Record<string, unknown>,
): Promise<T> {
  await telegramTextMotion(token, method, payload);
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(telegramCustomEmoji(method, payload)),
  });
  const data = (await response.json()) as TelegramApiResponse<T>;
  if (!response.ok || !data.ok) throw new TelegramApiError(data.description || `Telegram ${method} failed`, data.error_code || response.status);
  return data.result as T;
}

async function safeTelegramCall(
  token: string,
  method: string,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await telegramCall(token, method, payload);
  } catch (error) {
    console.warn(`Telegram ${method} failed`, error);
  }
}

function parseInstagramTarget(text: string): InstagramTarget | null {
  const matches = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  for (const raw of matches) {
    const candidate = raw.replace(/[),.!?\]}]+$/g, "");
    try {
      const url = new URL(candidate);
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      if (host !== "instagram.com" && !host.endsWith(".instagram.com")) continue;

      const parts = url.pathname.split("/").filter(Boolean);
      const storiesIndex = parts.indexOf("stories");
      if (storiesIndex >= 0) {
        const username = parts[storiesIndex + 1] || "";
        const id = parts[storiesIndex + 2] || "";
        if (username === "highlights" && /^\d+$/.test(id)) {
          return { kind: "highlight", url: url.toString(), highlightId: id };
        }
        if (username) {
          return {
            kind: "story",
            url: url.toString(),
            username,
            storyId: /^\d+$/.test(id) ? id : null,
          };
        }
      }

      for (const marker of ["reel", "reels", "p", "tv"]) {
        const markerIndex = parts.indexOf(marker);
        const shortcode = markerIndex >= 0 ? parts[markerIndex + 1] : "";
        if (shortcode && /^[A-Za-z0-9_-]+$/.test(shortcode)) {
          return { kind: "post", url: url.toString(), shortcode };
        }
      }
    } catch {
      // Try next URL.
    }
  }
  return null;
}

function shortcodeToMediaId(shortcode: string): string {
  const normalized = shortcode.length > 28 ? shortcode.slice(0, -28) : shortcode;
  let value = 0n;
  for (const char of normalized) {
    const digit = IG_SHORTCODE_ALPHABET.indexOf(char);
    if (digit < 0) throw new Error("INVALID_INSTAGRAM_SHORTCODE");
    value = value * 64n + BigInt(digit);
  }
  return value.toString();
}

function secretCookies(env: Env): CookieJar {
  const jar: CookieJar = new Map();
  const session = env.INSTAGRAM_SESSIONID?.trim();
  if (session) {
    jar.set("sessionid", session);
    if (!env.INSTAGRAM_DS_USER_ID?.trim()) {
      try {
        const possibleUserId = decodeURIComponent(session).split(":")[0];
        if (/^\d+$/.test(possibleUserId)) jar.set("ds_user_id", possibleUserId);
      } catch {
        // Keep encoded value untouched.
      }
    }
  }
  if (env.INSTAGRAM_CSRFTOKEN?.trim()) jar.set("csrftoken", env.INSTAGRAM_CSRFTOKEN.trim());
  if (env.INSTAGRAM_DS_USER_ID?.trim()) jar.set("ds_user_id", env.INSTAGRAM_DS_USER_ID.trim());
  if (env.INSTAGRAM_MID?.trim()) jar.set("mid", env.INSTAGRAM_MID.trim());
  if (env.INSTAGRAM_IG_DID?.trim()) jar.set("ig_did", env.INSTAGRAM_IG_DID.trim());
  return jar;
}

function cookieHeader(jar: CookieJar): string | null {
  const cookies = Array.from(jar.entries())
    .filter(([name]) => name !== IG_WWW_CLAIM_STATE_KEY)
    .map(([name, value]) => `${name}=${value}`);
  return cookies.length ? cookies.join("; ") : null;
}

function decodePrivateAuthorization(value: string, jar: CookieJar): void {
  const prefix = "Bearer IGT:2:";
  if (!value.startsWith(prefix)) return;
  try {
    const parsed = JSON.parse(atob(value.slice(prefix.length)));
    if (typeof parsed?.sessionid === "string" && parsed.sessionid) jar.set("sessionid", parsed.sessionid);
    if (/^\d+$/.test(String(parsed?.ds_user_id || ""))) jar.set("ds_user_id", String(parsed.ds_user_id));
  } catch {
    // Ignore malformed or changed authorization payloads.
  }
}

function absorbSetCookies(headers: Headers, jar: CookieJar): void {
  const wwwClaim = headers.get("x-ig-set-www-claim")?.trim();
  if (wwwClaim) jar.set(IG_WWW_CLAIM_STATE_KEY, wwwClaim);

  const xMid = headers.get("ig-set-x-mid")?.trim();
  if (xMid) jar.set("mid", xMid);

  const authorization = headers.get("ig-set-authorization")?.trim();
  if (authorization) decodePrivateAuthorization(authorization, jar);

  const routedRur = headers.get("ig-set-ig-u-rur")?.trim();
  if (routedRur) jar.set("rur", routedRur);

  const routedUserId = headers.get("ig-set-ig-u-ds-user-id")?.trim();
  if (routedUserId && /^\d+$/.test(routedUserId)) jar.set("ds_user_id", routedUserId);

  const extended = headers as Headers & {
    getSetCookie?: () => string[];
    getAll?: (name: string) => string[];
  };
  // Workers exposes getAll("Set-Cookie"); get() can lose later cookies.
  // Keep getSetCookie for standard runtimes and a bounded legacy fallback.
  const values = typeof extended.getAll === "function" ? extended.getAll("Set-Cookie")
    : typeof extended.getSetCookie === "function" ? extended.getSetCookie()
    : [headers.get("set-cookie") || ""];

  for (const combined of values) {
    // A comma inside an Expires date is not a new cookie. Only split before
    // an actual name=value pair, including on runtimes with combined fields.
    for (const value of combined.split(/,(?=\s*[A-Za-z0-9_!#$%&'*+.^`|~-]+=)/)) {
      const first = /^\s*([A-Za-z0-9_!#$%&'*+.^`|~-]+)=([^;]*)/.exec(value);
      if (!first) continue;
      const maxAge = /;\s*max-age\s*=\s*(-?\d+)\s*(?:;|$)/i.exec(value)?.[1];
      const expires = /;\s*expires\s*=\s*([^;]+)/i.exec(value)?.[1];
      const expired = maxAge !== undefined ? Number(maxAge) <= 0
        : expires !== undefined && Date.parse(expires) <= Date.now();
      const cookie = first[2].trim().replace(/^"(.*)"$/, "$1");
      if (!cookie || expired) jar.delete(first[1]);
      else jar.set(first[1], cookie);
    }
  }
}

function webHeaders(jar: CookieJar, referer = "https://www.instagram.com/"): Headers {
  const headers = new Headers({
    accept: "*/*",
    "accept-language": "en-US,en;q=0.8",
    referer,
    "user-agent": WEB_UA,
    "x-ig-app-id": WEB_APP_ID,
    "x-ig-www-claim": jar.get(IG_WWW_CLAIM_STATE_KEY) || "0",
  });
  const cookie = cookieHeader(jar);
  if (cookie) headers.set("cookie", cookie);
  const csrf = jar.get("csrftoken");
  if (csrf) headers.set("x-csrftoken", csrf);
  return headers;
}

function browserHeaders(jar: CookieJar, referer = "https://www.instagram.com/"): Headers {
  const headers = webHeaders(jar, referer);
  headers.set("accept", "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8");
  headers.set("upgrade-insecure-requests", "1");
  return headers;
}

function mobileHeaders(jar: CookieJar): Headers {
  const headers = new Headers({
    accept: "*/*",
    "accept-language": "en-US",
    "user-agent": IOS_UA,
    "x-ads-opt-out": "1",
    "x-fb-client-ip": "True",
    "x-fb-connection-type": "wifi",
    "x-fb-http-engine": "Liger",
    "x-fb-server-cluster": "True",
    "x-ig-app-id": IOS_APP_ID,
    "x-ig-app-locale": "en-US",
    "x-ig-connection-type": "WiFi",
    "x-ig-device-locale": "en-US",
    "x-ig-mapped-locale": "en-US",
    "x-ig-www-claim": jar.get(IG_WWW_CLAIM_STATE_KEY) || "0",
  });
  const cookie = cookieHeader(jar);
  if (cookie) headers.set("cookie", cookie);
  return headers;
}

function mediaHeaders(range?: string | null): Headers {
  const headers = new Headers({ accept: "*/*", referer: "https://www.instagram.com/" });
  if (range) headers.set("range", range);
  return headers;
}

function throwForInstagramStatus(status: number): void {
  if (status === 429) throw new Error("INSTAGRAM_RATE_LIMIT_429");
  if (status === 403) throw new Error("INSTAGRAM_ACCESS_403");
}

function numberOrZero(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function candidatesFromProduct(product: any): MediaCandidate[][] {
  const legacyNodes = Array.isArray(product?.edge_sidecar_to_children?.edges)
    ? product.edge_sidecar_to_children.edges.map((edge: any) => edge?.node).filter(Boolean)
    : [];
  const nodes = Array.isArray(product?.carousel_media)
    ? product.carousel_media
    : legacyNodes.length
      ? legacyNodes
      : [product];
  const groups: MediaCandidate[][] = [];

  for (const node of nodes) {
    const videos = Array.isArray(node?.video_versions) ? node.video_versions : [];
    const videoCandidates = videos
      .filter((item: any) => typeof item?.url === "string" && item.url.startsWith("https://"))
      .map((item: any) => ({
        kind: "video" as const,
        url: item.url,
        width: numberOrZero(item.width),
        height: numberOrZero(item.height),
      }));
    if (videoCandidates.length) {
      groups.push(videoCandidates);
      continue;
    }

    if (typeof node?.video_url === "string" && node.video_url.startsWith("https://")) {
      groups.push([{ kind: "video", url: node.video_url, width: numberOrZero(node.width), height: numberOrZero(node.height) }]);
      continue;
    }

    // A video's cover is not a successful video download.
    if (node?.is_video === true || node?.media_type === 2 || node?.__typename === "GraphVideo") continue;

    const images = Array.isArray(node?.image_versions2?.candidates) ? node.image_versions2.candidates : [];
    const imageCandidates = images
      .filter((item: any) => typeof item?.url === "string" && item.url.startsWith("https://"))
      .map((item: any) => ({
        kind: "photo" as const,
        url: item.url,
        width: numberOrZero(item.width),
        height: numberOrZero(item.height),
      }));
    if (imageCandidates.length) {
      groups.push(imageCandidates);
      continue;
    }

    const displayUrl = node?.display_url || node?.display_src;
    if (typeof displayUrl === "string" && displayUrl.startsWith("https://")) {
      groups.push([{ kind: "photo", url: displayUrl, width: numberOrZero(node.width), height: numberOrZero(node.height) }]);
    }
  }

  return groups;
}

function decodeEscapedUrl(value: string): string | null {
  const decoded = value
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&")
    .replace(/&#x26;/gi, "&");
  return decoded.startsWith("https://") ? decoded : null;
}

function candidatesFromHtmlMeta(html: string): MediaCandidate[][] {
  const found: MediaCandidate[] = [];
  const videoPatterns = [
    /<meta[^>]+property=["']og:video(?::(?:url|secure_url))?["'][^>]+content=["']([^"']+)["'][^>]*>/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:video(?::(?:url|secure_url))?["'][^>]*>/gi,
  ];
  for (const pattern of videoPatterns) {
    for (const match of html.matchAll(pattern)) {
      const url = decodeEscapedUrl(match[1] || "");
      if (url) found.push({ kind: "video", url, width: 0, height: 0 });
    }
  }
  const unique = Array.from(new Map(found.map((item) => [item.url, item])).values());
  return unique.map((item) => [item]);
}

function extractCsrfFromHtml(html: string): string | null {
  return (
    /"csrf_token":"([^"]+)"/.exec(html)?.[1] ||
    /\["InstagramSecurityConfig",\[\],\{"csrf_token":"([^"]+)"/.exec(html)?.[1] ||
    null
  );
}

function extractDtsgToken(html: string): string | null {
  return (
    /"dtsg":\{"token":"([^"]+)"/.exec(html)?.[1] ||
    /\["DTSGInitialData",\[\],\{"token":"([^"]+)"/.exec(html)?.[1] ||
    null
  );
}

async function fetchPostResponse(
  url: string, headers: Headers, jar: CookieJar,
  init: Pick<RequestInit, "method" | "body"> = {},
): Promise<Response> {
  let current = new URL(url);
  const shortcode = /^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/.exec(current.pathname)?.[1];
  const visited = new Set<string>();
  const signal = AbortSignal.timeout(12_000);
  for (let hop = 0; ; hop++) {
    visited.add(current.href);
    const requestHeaders = new Headers(headers);
    const cookie = cookieHeader(jar);
    if (cookie) requestHeaders.set("cookie", cookie);
    else requestHeaders.delete("cookie");
    if (jar.get("csrftoken")) requestHeaders.set("x-csrftoken", jar.get("csrftoken")!);
    else requestHeaders.delete("x-csrftoken");
    let response: Response;
    try {
      response = await fetch(current.href, { ...init, headers: requestHeaders, redirect: "manual", signal });
    } catch {
      throw new Error("INSTAGRAM_NETWORK_ERROR");
    }
    absorbSetCookies(response.headers, jar);
    if (response.status === 429) {
      await response.body?.cancel().catch(() => undefined);
      throw new InstagramThrottleError(instagramThrottle(response, current.href, "http"));
    }
    if (response.status < 300 || response.status >= 400) return response;
    await response.body?.cancel().catch(() => undefined);
    let location: URL;
    try {
      const next = response.headers.get("location");
      if (!next) throw new Error();
      location = new URL(next, current);
    } catch {
      throw new Error("INSTAGRAM_REDIRECT_INVALID");
    }
    if (location.protocol !== "https:" || !["www.instagram.com", "instagram.com", "i.instagram.com"].includes(location.hostname)
        || location.username || location.password || location.port) throw new Error("INSTAGRAM_REDIRECT_UNSAFE");
    if (/^\/(?:challenge|checkpoint)(?:\/|$)/.test(location.pathname)) throw new Error("INSTAGRAM_CHALLENGE_REQUIRED");
    if (/^\/accounts\/login(?:\/|$)/.test(location.pathname)) throw new Error("INSTAGRAM_LOGIN_REQUIRED");
    if (/^\/(?:accounts\/)?consent(?:\/|$)/.test(location.pathname)) throw new Error("INSTAGRAM_CONSENT_REQUIRED");
    if (location.pathname === "/") throw new Error("INSTAGRAM_REDIRECT_HOME");
    if (location.pathname.startsWith("/accounts/")) throw new Error("INSTAGRAM_REDIRECT_ACCOUNT");
    const destination = /^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname)?.[1];
    if (!shortcode || destination !== shortcode || location.hostname === "i.instagram.com") throw new Error("INSTAGRAM_REDIRECT_UNSUPPORTED");
    if (visited.has(location.href)) throw new Error("INSTAGRAM_REDIRECT_LOOP");
    if (hop >= 2) throw new Error("INSTAGRAM_REDIRECT_LIMIT");
    current = location;
  }
}

async function fetchJson(
  url: string, headers: Headers, jar: CookieJar,
  init: Pick<RequestInit, "method" | "body"> = {},
): Promise<{ data: any }> {
  const response = await fetchPostResponse(url, headers, jar, init);
  return readPostJson(response, url);
}

async function readPostJson(response: Response, url: string): Promise<{ data: any }> {
  let data: any = null;
  try { data = await response.json(); } catch (error) {
    if (!(error instanceof SyntaxError)) throw new Error("INSTAGRAM_NETWORK_ERROR");
  }
  // Instagram often returns a precise login/challenge rejection with HTTP 400
  // or 403. Classify it before reducing the response to its status alone.
  try { throwPostAccessFailure(data); } catch (error) {
    if (error instanceof Error && ["INSTAGRAM_RATE_LIMIT_429", "INSTAGRAM_FEEDBACK_REQUIRED"].includes(error.message)) {
      const graphql = Array.isArray(data?.errors) ? data.errors.find((item: any) =>
        item?.code === 1675004 || /rate limit exceeded/i.test(String(item?.message || ""))) : undefined;
      const source = error.message === "INSTAGRAM_FEEDBACK_REQUIRED" ? "feedback" : graphql ? "graphql" : "api";
      const info = instagramThrottle(response, url, source);
      if (Number.isSafeInteger(graphql?.code)) info.graphqlCode = graphql.code;
      throw new InstagramThrottleError(info, error.message);
    }
    throw error;
  }
  throwForInstagramStatus(response.status);
  if (!response.ok) throw new Error(response.status === 401 ? "INSTAGRAM_LOGIN_REQUIRED" : `INSTAGRAM_HTTP_${response.status}`);
  if (!data || typeof data !== "object") throw new Error(`INSTAGRAM_NON_JSON_HTTP_${response.status}`);
  return { data };
}

function throwPostAccessFailure(data: any): void {
  if (Array.isArray(data?.errors) && data.errors.some((error: any) =>
    error?.code === 1675004 || /rate limit exceeded/i.test(String(error?.message || "")))) {
    throw new Error("INSTAGRAM_RATE_LIMIT_429");
  }
  const marker = String(data?.message || data?.error_type || "").toLowerCase();
  if (/^(?:login_required|session_expired|user_has_logged_out)$/.test(marker)) throw new Error("INSTAGRAM_LOGIN_REQUIRED");
  if (data?.challenge || data?.checkpoint_url || /^(?:challenge_required|checkpoint_required)$/.test(marker)) {
    throw new Error("INSTAGRAM_CHALLENGE_REQUIRED");
  }
  if (marker === "consent_required") throw new Error("INSTAGRAM_CONSENT_REQUIRED");
  if (marker === "feedback_required") throw new Error("INSTAGRAM_FEEDBACK_REQUIRED");
  if (/please wait|rate_limit|too many requests/.test(marker)) throw new Error("INSTAGRAM_RATE_LIMIT_429");
  if (data?.status === "fail" || data?.errors?.length) throw new Error("INSTAGRAM_API_REJECTED");
}

async function fetchHtml(
  url: string,
  headers: Headers,
  jar: CookieJar,
): Promise<string> {
  const response = await fetchPostResponse(url, headers, jar);
  // Webpage requests can also return a JSON security/activity rejection. Use
  // the same classifier and stop before another authenticated endpoint runs.
  if (response.headers.get("content-type")?.includes("application/json")) {
    await readPostJson(response, url);
    return "";
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throwForInstagramStatus(response.status);
    throw new Error(response.status === 401 ? "INSTAGRAM_LOGIN_REQUIRED" : `INSTAGRAM_HTTP_${response.status}`);
  }
  let html: string;
  try { html = await response.text(); } catch { throw new Error("INSTAGRAM_NETWORK_ERROR"); }
  if (/<form\b[^>]*(?:action=["'][^"']*\/accounts\/login|id=["']loginForm["'])/i.test(html)) throw new Error("INSTAGRAM_LOGIN_REQUIRED");
  if (/<form\b[^>]*action=["'][^"']*\/(?:challenge|checkpoint)(?:\/|["'])/i.test(html)) throw new Error("INSTAGRAM_CHALLENGE_REQUIRED");
  return html;
}

async function resolveViaMobileMediaInfo(
  target: Extract<InstagramTarget, { kind: "post" }>,
  jar: CookieJar,
): Promise<MediaCandidate[][] | null> {
  // The ID is encoded in the shortcode. oEmbed is a separate access-controlled
  // endpoint: its 403 must never prevent requesting the actual media info.
  const mediaId = shortcodeToMediaId(target.shortcode);

  const media = await fetchJson(
    `https://i.instagram.com/api/v1/media/${mediaId}/info/`,
    mobileHeaders(jar),
    jar,
  );
  const product = media.data?.items?.[0];
  if (!product) return null;

  const groups = candidatesFromProduct(product);
  if (groups.length) {
    console.log("instagram resolver success", { resolver: "public-mobile-api" });
    return groups;
  }
  return null;
}

function exactPostGroups(value: unknown, shortcode: string, mediaId: string, depth = 0): MediaCandidate[][] {
  if (depth > 18 || !value || typeof value !== "object") return [];
  if (!Array.isArray(value)) {
    const item = value as Record<string, any>;
    const code = item.shortcode || item.code;
    if (code && code !== shortcode) return [];
    if (code === shortcode || String(item.pk || item.id || "").split("_")[0] === mediaId) {
      const groups = candidatesFromProduct(item);
      if (groups.length) return groups;
    }
  }
  for (const child of Object.values(value)) {
    const groups = exactPostGroups(child, shortcode, mediaId, depth + 1);
    if (groups.length) return groups;
  }
  return [];
}

async function resolveViaPostPage(
  target: Extract<InstagramTarget, { kind: "post" }>, jar: CookieJar,
): Promise<MediaCandidate[][] | null> {
  // Reuse the requested page's state for web-info when Instagram sends only
  // its app shell. The media-info API can require login for a public post.
  // Keep the media route from the supplied link: a Reel should not silently
  // become /p/. The shortcode was already validated by parseInstagramTarget.
  const route = /\/(p|reels?|tv)\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(new URL(target.url).pathname);
  const kind = route?.[2] === target.shortcode
    ? route[1] === "reels" ? "reel" : route[1] : "p";
  const page = await fetchHtml(`https://www.instagram.com/${kind}/${target.shortcode}/`, browserHeaders(jar), jar);
  // Reuse anonymous page cookies/CSRF for the exact-post web-info query.
  const csrf = extractCsrfFromHtml(page);
  if (csrf) jar.set("csrftoken", csrf);
  const groups = exactPostGroups(safeJsonScripts(page), target.shortcode, shortcodeToMediaId(target.shortcode));
  if (groups.length) return groups;
  const meta = page.match(/<meta\b[^>]*\bproperty=["']og:video(?::(?:url|secure_url))?["'][^>]*>/gi) || [];
  const fromMeta = candidatesFromHtmlMeta(meta.join("\n"));
  if (fromMeta.length) return fromMeta;
  if (!jar.get("csrftoken")) return null;

  // The shortcode web-info query returns media omitted from the HTML app shell.
  // Reuse page tokens rather than requiring another homepage bootstrap.
  const headers = webHeaders(jar, target.url);
  headers.set("content-type", "application/x-www-form-urlencoded");
  headers.set("origin", "https://www.instagram.com");
  headers.set("x-requested-with", "XMLHttpRequest");
  const lsd = /\["LSD",\[\],\{"token":"([^"]+)"/.exec(page)?.[1];
  if (lsd) headers.set("x-fb-lsd", lsd);
  const response = await fetchJson("https://www.instagram.com/graphql/query", headers, jar, {
    method: "POST",
    body: new URLSearchParams({
      doc_id: POST_WEB_INFO_DOC_ID,
      variables: JSON.stringify({
        shortcode: target.shortcode,
        __relay_internal__pv__PolarisAIGMMediaWebLabelEnabledrelayprovider: false,
      }),
      server_timestamps: "true",
    }).toString(),
  });
  const items = response.data?.data?.xdt_api__v1__media__shortcode__web_info?.items;
  const fromWebInfo = exactPostGroups(items, target.shortcode, shortcodeToMediaId(target.shortcode));
  if (fromWebInfo.length) {
    console.log("instagram resolver success", { resolver: "public-graphql-web-info" });
    return fromWebInfo;
  }
  return null;
}

// One TopAPI Actor run per public post/Reel. Its output has a different
// structure from Bright Data: childPosts are ordered carousel slides, whereas
// images are alternative sizes of a single photo. Never infer a video's file
// from its displayUrl cover.
function providerDiagnosticText(value: string, secret: string): string {
  return value.split(secret).join("[REDACTED]")
    .replace(/bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/https?:\/\/[^\s<>"']+/gi, "[URL]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]")
    .replace(/[A-Za-z0-9_-]{24,}/g, "[REDACTED]")
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, 400);
}

function providerRecordDiagnostic(row: Record<string, any>, secret: string): { providerCode?: string; providerMessage?: string } {
  const raw = row.error_code ?? row.error_type ?? row.code;
  const providerCode = typeof raw === "string" && /^[a-z][a-z0-9_-]{0,63}$/i.test(raw)
    && !raw.toLowerCase().includes(secret.toLowerCase()) ? raw.toLowerCase() : undefined;
  const message = typeof row.error === "string" ? row.error
    : typeof row.error?.message === "string" ? row.error.message : "";
  return { ...(providerCode ? { providerCode } : {}),
    ...(message ? { providerMessage: providerDiagnosticText(message, secret) } : {}) };
}

async function resolvePostWithTopApi(
  target: Extract<InstagramTarget, { kind: "post" }>, apiToken: string,
): Promise<MediaCandidate[][]> {
  const route = /\/(p|reels?|tv)\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(new URL(target.url).pathname);
  const isReel = route?.[1] === "reel" || route?.[1] === "reels";
  const canonicalUrl = "https://www.instagram.com/" + (isReel ? "reel" : "p") + "/" + target.shortcode + "/";
  const actorApi = "https://api.apify.com/v2/actors/topapi~instagram-scraper";
  const authorization = "Bearer " + apiToken;
  const startedAt = Date.now();
  const elapsed = () => Math.max(0, Date.now() - startedAt);
  const authHeaders = { authorization, accept: "application/json" };

  // Run once and receive its ID immediately. Keeping a sync HTTP connection
  // open for several minutes loses the run ID when Cloudflare or the upstream
  // closes an idle connection. Status and dataset GETs never start paid runs.
  let started: Response;
  try {
    started = await fetch(actorApi + "/runs?waitForFinish=0&restartOnError=false", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        postUrls: [canonicalUrl],
        postType: "all",
        dataDetailLevel: "detailedData",
        maxItems: 1,
        resultsLimit: 1,
        includeVideoViewCount: false,
        includeLatestComments: false,
        includeProfileSummary: false,
        compact: false,
      }),
      // Redirects are reported explicitly, not disguised as network errors.
      // Never forward Authorization to an unexpected redirect destination.
      redirect: "manual",
      signal: AbortSignal.timeout(25_000),
    });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
    console.warn("instagram topapi request failed", {
      stage: "start", kind: isReel ? "reels" : "posts",
      reason: timeout ? "timeout" : "network",
      errorType: error instanceof Error ? error.name.slice(0, 32) : "unknown",
      durationMs: elapsed(),
    });
    // An interrupted POST might already have started a billable Actor run.
    // Never re-POST a paid extraction after an ambiguous outcome.
    throw new Error(timeout ? "TOPAPI_TIMEOUT" : "TOPAPI_NETWORK_ERROR");
  }
  if (!started.ok) {
    const failure: any = await started.json().catch(() => null);
    const rawCode = typeof failure?.error?.type === "string" ? failure.error.type : "";
    const providerCode = /^[a-zA-Z0-9_-]{1,64}$/.test(rawCode) ? rawCode : undefined;
    console.warn("instagram topapi rejected", {
      stage: "start", status: started.status,
      kind: isReel ? "reels" : "posts", durationMs: elapsed(),
      ...(providerCode ? { providerCode } : {}),
    });
    if (started.status === 401 || started.status === 403) throw new Error("TOPAPI_AUTH_ERROR");
    if (started.status === 402 || started.status === 429) throw new Error("TOPAPI_QUOTA_OR_RATE_LIMIT");
    if ([400, 404, 422].includes(started.status)) throw new Error("TOPAPI_UNAVAILABLE");
    throw new Error("TOPAPI_AMBIGUOUS_PROVIDER_ERROR");
  }
  const startedBody: any = await started.json().catch(() => null);
  const initial = startedBody?.data;
  const runId = typeof initial?.id === "string" ? initial.id : "";
  const safeApifyId = (value: unknown): value is string =>
    typeof value === "string" && /^[a-zA-Z0-9]{6,40}$/.test(value);
  if (!safeApifyId(runId)) {
    console.warn("instagram topapi missing run reference", {
      stage: "start", status: started.status, durationMs: elapsed(),
    });
    throw new Error("TOPAPI_AMBIGUOUS_PROVIDER_ERROR");
  }
  console.log("instagram topapi run started", {
    kind: isReel ? "reels" : "posts", runId, durationMs: elapsed(),
  });

  let run = initial;
  // Each status read waits no longer than 20s upstream. The Workflow step
  // allows 8 minutes; we cap waiting at ~4 minutes, without any new paid POST.
  for (let attempt = 0; attempt < 12 && run?.status !== "SUCCEEDED"; attempt++) {
    if (["FAILED", "ABORTED", "TIMED-OUT"].includes(String(run?.status))) {
      console.warn("instagram topapi actor failed", {
        runId, status: run.status, kind: isReel ? "reels" : "posts",
        durationMs: elapsed(),
      });
      throw new Error("TOPAPI_UNAVAILABLE");
    }
    let poll: Response;
    try {
      poll = await fetch("https://api.apify.com/v2/actor-runs/" + runId + "?waitForFinish=20", {
        headers: authHeaders, redirect: "manual",
        signal: AbortSignal.timeout(28_000),
      });
    } catch (error) {
      const timeout = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
      console.warn("instagram topapi status unavailable", {
        runId, stage: "poll", reason: timeout ? "timeout" : "network",
        durationMs: elapsed(),
      });
      // A GET failure is safe to retry, unlike starting another Actor run.
      if (attempt === 11) throw new Error("TOPAPI_STATUS_UNAVAILABLE");
      continue;
    }
    if (!poll.ok) {
      await poll.body?.cancel().catch(() => undefined);
      console.warn("instagram topapi status rejected", {
        runId, stage: "poll", status: poll.status, durationMs: elapsed(),
      });
      if (poll.status === 401 || poll.status === 403) throw new Error("TOPAPI_AUTH_ERROR");
      if (attempt === 11 || (poll.status >= 400 && poll.status < 500 && poll.status !== 429))
        throw new Error("TOPAPI_STATUS_UNAVAILABLE");
      continue;
    }
    const statusBody: any = await poll.json().catch(() => null);
    if (!statusBody?.data || statusBody.data.id !== runId) {
      console.warn("instagram topapi status invalid", { runId, stage: "poll" });
      throw new Error("TOPAPI_STATUS_UNAVAILABLE");
    }
    run = statusBody.data;
  }
  if (["FAILED", "ABORTED", "TIMED-OUT"].includes(String(run?.status))) {
    console.warn("instagram topapi actor failed", {
      runId, status: run.status, kind: isReel ? "reels" : "posts",
      durationMs: elapsed(),
    });
    throw new Error("TOPAPI_UNAVAILABLE");
  }
  if (run?.status !== "SUCCEEDED") {
    console.warn("instagram topapi still running", {
      runId, status: typeof run?.status === "string" ? run.status.slice(0, 24) : "unknown",
      durationMs: elapsed(),
    });
    // The running Actor remains known; do not make a second paid request.
    throw new Error("TOPAPI_STILL_RUNNING");
  }

  const datasetId = run.defaultDatasetId || initial.defaultDatasetId;
  if (!safeApifyId(datasetId)) {
    console.warn("instagram topapi missing dataset", { runId, stage: "result" });
    throw new Error("TOPAPI_STATUS_UNAVAILABLE");
  }
  let dataset: Response;
  try {
    dataset = await fetch("https://api.apify.com/v2/datasets/" + datasetId + "/items?format=json&limit=2", {
      headers: authHeaders, redirect: "manual", signal: AbortSignal.timeout(25_000),
    });
  } catch {
    console.warn("instagram topapi dataset unavailable", { runId, stage: "result", reason: "network" });
    throw new Error("TOPAPI_STATUS_UNAVAILABLE");
  }
  if (!dataset.ok) {
    await dataset.body?.cancel().catch(() => undefined);
    console.warn("instagram topapi dataset rejected", { runId, status: dataset.status, stage: "result" });
    throw new Error("TOPAPI_STATUS_UNAVAILABLE");
  }
  let payload: unknown;
  try { payload = await dataset.json(); }
  catch {
    console.warn("instagram topapi invalid result", { runId, datasetId, reason: "invalid_dataset_json" });
    throw new Error("TOPAPI_INVALID_RESULT");
  }
  const mediaState = (value: unknown): string => {
    if (value === undefined) return "missing";
    if (value === null) return "null";
    if (typeof value !== "string") return "non_string";
    if (!value.trim()) return "empty";
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.port) return "invalid_url";
      return allowedMediaHost(url.hostname) ? "accepted" : "unsupported_host";
    } catch { return "invalid_url"; }
  };
  const noMedia = (reason: string, row?: Record<string, any>): never => {
    const type = typeof row?.type === "string" ? row.type.toLowerCase() : "";
    const detail = row?.dataDetailLevel;
    console.warn("instagram topapi no media", {
      runId, datasetId, kind: isReel ? "reels" : "posts", reason,
      ...(typeof run?.statusMessage === "string" ? { runMessage: providerDiagnosticText(run.statusMessage, apiToken) } : {}),
      records: Array.isArray(payload) ? payload.length : null,
      mediaType: ["image", "photo", "video", "sidecar", "carousel", "profile"].includes(type) ? type : "unknown",
      detailLevel: detail === "basicData" || detail === "detailedData" ? detail : "unspecified",
      videoUrlState: mediaState(row?.videoUrl), displayUrlState: mediaState(row?.displayUrl),
      childCount: Array.isArray(row?.childPosts) ? row.childPosts.length : null,
      // Fixed field names only: no credentials, signed media URLs or captions.
      fields: ["type", "videoUrl", "displayUrl", "images", "childPosts", "dataDetailLevel", "productType", "error", "error_type"]
        .filter(field => row && Object.prototype.hasOwnProperty.call(row, field)),
    });
    throw new Error("TOPAPI_NO_MEDIA");
  };
  if (!Array.isArray(payload)) {
    console.warn("instagram topapi invalid result", { runId, datasetId, reason: "dataset_not_array" });
    throw new Error("TOPAPI_INVALID_RESULT");
  }
  if (!payload.length) noMedia("empty_dataset");
  if (payload.length !== 1 || !payload[0] || typeof payload[0] !== "object"
      || Array.isArray(payload[0])) throw new Error("TOPAPI_INVALID_RESULT");
  const item = payload[0] as Record<string, any>;
  if (item.error || item.error_type || item.error_code || item.status === "fail") {
    const diagnostic = providerRecordDiagnostic(item, apiToken);
    console.warn("instagram topapi provider error record", { runId, datasetId, ...diagnostic });
    throw new Error(diagnostic.providerCode
      ? "TOPAPI_RECORD_" + diagnostic.providerCode.toUpperCase().replace(/-/g, "_") : "TOPAPI_UNAVAILABLE");
  }

  // Verify the returned result matches the exact URL requested. The uploader
  // must never publish a different user's post on an incorrect Actor result.
  for (const field of ["shortCode", "shortcode"]) {
    if (typeof item[field] === "string" && item[field] !== target.shortcode)
      throw new Error("TOPAPI_WRONG_POST");
  }
  for (const field of ["url", "inputUrl"]) {
    if (typeof item[field] !== "string") continue;
    const parsed = /\/(?:p|reels?|tv)\/([A-Za-z0-9_-]+)(?:\/|$|\?)/.exec(item[field]);
    if (parsed && parsed[1] !== target.shortcode) throw new Error("TOPAPI_WRONG_POST");
  }

  function cdn(value: unknown): string | null {
    if (typeof value !== "string") return null;
    try {
      const u = new URL(value);
      return u.protocol === "https:" && !u.username && !u.password && !u.port
        && allowedMediaHost(u.hostname) ? u.toString() : null;
    } catch { return null; }
  }
  function photo(node: Record<string, any>): MediaCandidate[] | null {
    // displayUrl is the preferred full-size image. 'images' are alternate
    // resolutions, not individual carousel slides.
    const alternatives = Array.isArray(node.images) ? node.images : [];
    const u = cdn(node.displayUrl)
      || alternatives.map((value: any) => cdn(value?.url || value)).find(Boolean);
    if (!u) return null;
    return [{kind:"photo", url:u,
      width:numberOrZero(node.dimensionsWidth ?? node.width),
      height:numberOrZero(node.dimensionsHeight ?? node.height)}];
  }
  function video(node: Record<string, any>): MediaCandidate[] | null {
    const u = cdn(node.videoUrl);
    if (!u) return null;
    return [{kind:"video", url:u,
      width:numberOrZero(node.dimensionsWidth ?? node.width),
      height:numberOrZero(node.dimensionsHeight ?? node.height)}];
  }
  const type = String(item.type || "").toLowerCase();
  const isCarousel = type === "sidecar" || type === "carousel"
    || item.productType === "carousel_container"
    || (Array.isArray(item.childPosts) && item.childPosts.length > 0);
  if (isCarousel) {
    const slides = item.childPosts;
    if (!Array.isArray(slides) || !slides.length || slides.length > 20)
      throw new Error("TOPAPI_INCOMPLETE_CAROUSEL");
    const groups: MediaCandidate[][] = [];
    for (const slide of slides) {
      if (!slide || typeof slide !== "object" || Array.isArray(slide))
        throw new Error("TOPAPI_INCOMPLETE_CAROUSEL");
      const slideType = String(slide.type || "").toLowerCase();
      const isVideo = slideType === "video" || slide.isVideo === true;
      const isPhoto = slideType === "image" || slideType === "photo";
      // Unknown slide types cannot safely be classified from cover images.
      const group = isVideo ? video(slide) : isPhoto ? photo(slide) : null;
      if (!group) throw new Error("TOPAPI_INCOMPLETE_CAROUSEL");
      groups.push(group);
    }
    return groups;
  }
  // The returned media type takes precedence over the submitted URL route.
  // A matching shortcode with an explicit Image row is an image, even if
  // Instagram/its share link presented it under /reel/. Never use a Video
  // row's displayUrl as a replacement for its missing videoUrl.
  if (type === "video" || item.isVideo === true) {
    const found = video(item);
    if (!found) return noMedia("video_url_unavailable", item);
    return [found];
  }
  if (type === "image" || type === "photo") {
    const found = photo(item);
    if (!found) return noMedia("image_url_unavailable", item);
    return [found];
  }
  // No declared type: accept an actual videoUrl, never a possible cover as a
  // replacement for a missing video. Unknown image-only records are ambiguous.
  const found = video(item);
  if (found) return [found];
  return noMedia(isReel ? "video_url_unavailable" : "unknown_media_type", item);
}

// Bright Data returns metadata and signed CDN URLs, not a media file.
// Use the documented synchronous Web Scraper API for one exact post/Reel;
// never submit a second paid extraction as a fallback after an ambiguous run.
async function resolvePostWithBrightData(
  target: Extract<InstagramTarget, { kind: "post" }>, apiKey: string, recordExtraction?: () => Promise<void>,
): Promise<MediaCandidate[][]> {
  const route = /\/(p|reels?|tv)\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(new URL(target.url).pathname);
  const isReel = route?.[1] === "reel" || route?.[1] === "reels";
  const datasetId = isReel ? BRIGHTDATA_REEL_DATASET : BRIGHTDATA_POST_DATASET;
  const canonicalUrl = `https://www.instagram.com/${isReel ? "reel" : "p"}/${target.shortcode}/`;
  const endpoint = `https://api.brightdata.com/datasets/v3/scrape?dataset_id=${datasetId}&format=json&include_errors=true`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify([{ url: canonicalUrl }]),
      signal: AbortSignal.timeout(65_000),
    });
  } catch {
    throw new Error("BRIGHTDATA_NETWORK_ERROR");
  }
  // An accepted snapshot is still running. Retrying a scrape here would
  // launch a second potentially billable job, so report it without polling.
  if (response.status === 202) {
    const accepted = await response.json().catch(() => null) as { snapshot_id?: unknown } | null;
    console.warn("instagram brightdata pending", {
      snapshot: typeof accepted?.snapshot_id === "string" ? accepted.snapshot_id : undefined,
    });
    throw new Error("BRIGHTDATA_PENDING");
  }
  if (!response.ok) {
    // Bright Data documents both JSON validation errors and plain-text HTTP
    // errors. Reading only response.json() silently discarded the latter.
    const raw = await response.text().catch(() => "");
    let failure: any;
    try { failure = JSON.parse(raw); } catch { failure = null; }
    const rawCode = typeof failure?.code === "string" ? failure.code : "";
    const code = /^[a-zA-Z0-9_-]{1,64}$/.test(rawCode) && !rawCode.includes(apiKey) ? rawCode : undefined;
    const message = typeof failure === "string" ? failure
      : typeof failure?.error === "string" ? failure.error
      : typeof failure?.message === "string" ? failure.message
      : failure?.error && typeof failure.error.message === "string" ? failure.error.message
      : failure ? "" : raw;
    // Preserve the provider's explanation, never the submitted input/line,
    // authorization or signed URLs. Bound and redact before logging.
    const clean = (value: string) => providerDiagnosticText(value, apiKey);
    const validation = Array.isArray(failure?.errors) ? failure.errors.slice(0, 8).flatMap((entry: unknown) => {
      if (!Array.isArray(entry) || !["url", "input", "country", "dataset_id"].includes(entry[0])) return [];
      return [{ field: entry[0], ...(typeof entry[1] === "string" ? { reason: clean(entry[1]) } : {}) }];
    }) : [];
    const explanation = message.trim().toLowerCase();
    let reason = "unclassified";
    let errorCode = `BRIGHTDATA_SERVICE_HTTP_${response.status}`;
    if (response.status === 401 || response.status === 403) errorCode = "BRIGHTDATA_AUTH_ERROR";
    else if (response.status === 402) errorCode = "BRIGHTDATA_CREDITS_ERROR";
    else if (response.status === 429) errorCode = "BRIGHTDATA_RATE_LIMIT";
    else if (response.status === 404) errorCode = "BRIGHTDATA_DATASET_UNAVAILABLE";
    else if (response.status === 400 || response.status === 422) {
      // A 400 alone does not prove malformed input. Classify only explicit
      // provider evidence; unknown account/service rejections remain unknown.
      errorCode = "BRIGHTDATA_REQUEST_REJECTED";
      if (code === "validation_error" || explanation === "invalid input provided") {
        reason = "input_validation"; errorCode = "BRIGHTDATA_INVALID_REQUEST";
      } else if (code === "parse_error" || explanation.startsWith("parser cannot parse input")) {
        reason = "invalid_json"; errorCode = "BRIGHTDATA_INVALID_REQUEST";
      } else if (explanation === "no data to trigger") {
        reason = "empty_input"; errorCode = "BRIGHTDATA_EMPTY_INPUT";
      } else if (/^should be at least \d+ inputs\.?$/.test(explanation)) {
        reason = "minimum_inputs"; errorCode = "BRIGHTDATA_MINIMUM_INPUTS";
      }
    }
    console.warn("instagram brightdata rejected", {
      status: response.status, dataset: isReel ? "reels" : "posts", ...(code ? { code } : {}),
      reason, ...(message ? { providerMessage: clean(message) } : {}),
      ...(validation.length ? { validation } : {}),
    });
    throw new Error(errorCode);
  }
  const payload: unknown = await response.json().catch(() => null);
  const rows: unknown[] = Array.isArray(payload) ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as any).data) ? (payload as any).data
    : payload ? [payload] : [];

  // A successful HTTP response may contain only metadata, an error record,
  // or media links on a different host. Distinguish these without logging
  // post content, media URLs, account data, or credentials.
  function noMedia(reason: string, value?: unknown): never {
    const row = value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown> : {};
    const candidate = row.video_url;
    let videoUrlState = "missing";
    if (typeof candidate === "string" && candidate.length) {
      try {
        const url = new URL(candidate);
        videoUrlState = url.protocol === "https:" && !url.username && !url.password && !url.port
          && allowedMediaHost(url.hostname) ? "accepted" : "unsupported_host";
      } catch { videoUrlState = "invalid"; }
    } else if (candidate !== undefined && candidate !== null) videoUrlState = "non_string";

    // Log only a fixed set of known field names, never arbitrary upstream values.
    const knownFields = ["video_url", "videos", "photos", "carousel_media", "image_url", "display_url",
      "thumbnail", "error", "error_type", "error_code", "status", "code", "url", "shortcode", "content_type",
      "product_type", "post_content", "media", "images"];
    console.warn("instagram brightdata no media", {
      dataset: isReel ? "reels" : "posts", status: response.status, reason,
      records: rows.length,
      ...(reason === "provider_error_record" ? providerRecordDiagnostic(row, apiKey) : {}),
      fields: knownFields.filter(key => Object.prototype.hasOwnProperty.call(row, key)),
      videoUrlState,
      videoCount: Array.isArray(row.videos) ? row.videos.length : null,
      photoCount: Array.isArray(row.photos) ? row.photos.length : null,
      carouselCount: Array.isArray(row.carousel_media) ? row.carousel_media.length : null,
    });
    const diagnostic = reason === "provider_error_record" ? providerRecordDiagnostic(row, apiKey) : {};
    throw new Error(reason === "provider_error_record"
      ? diagnostic.providerCode ? "BRIGHTDATA_RECORD_" + diagnostic.providerCode.toUpperCase().replace(/-/g, "_") : "BRIGHTDATA_PROVIDER_ERROR"
      : "BRIGHTDATA_NO_MEDIA");
  }

  if (rows.length !== 1 || !rows[0] || typeof rows[0] !== "object") noMedia("invalid_record_count");
  const item = rows[0] as Record<string, any>;
  if (item.error || item.error_type || item.error_code || item.status === "fail") noMedia("provider_error_record", item);
  // Count the successful provider record even if probing or Telegram later fails.
  if (recordExtraction) await recordExtraction();

  // An unrelated record must not become a download for the user's link.
  const returnedShortcode = String(item.shortcode || "").trim();
  const returnedUrl = typeof item.url === "string" ? item.url : "";
  const urlShortcode = /\/(?:p|reels?|tv)\/([A-Za-z0-9_-]+)(?:\/|$|\?)/.exec(returnedUrl)?.[1];
  if ((returnedShortcode && returnedShortcode !== target.shortcode)
      || (urlShortcode && urlShortcode !== target.shortcode)) throw new Error("BRIGHTDATA_WRONG_POST");

  function mediaUrl(value: unknown): string | null {
    if (typeof value !== "string") return null;
    try {
      const url = new URL(value);
      // Media proxy already restricts these hosts; apply the same restriction
      // before probing source URLs returned by a third-party provider.
      return url.protocol === "https:" && !url.username && !url.password && !url.port
        && allowedMediaHost(url.hostname) ? url.toString() : null;
    } catch { return null; }
  }
  function urls(value: unknown): string[] {
    return Array.isArray(value) ? value.map(mediaUrl).filter((url): url is string => Boolean(url))
      : [];
  }
  function candidate(kind: MediaKind, url: string): MediaCandidate[] {
    return [{ kind, url, width: 0, height: 0 }];
  }

  // Preserve slide order when an ordered carousel is explicitly provided.
  const carousel = Array.isArray(item.carousel_media) ? item.carousel_media : null;
  if (carousel?.length) {
    const groups: MediaCandidate[][] = [];
    for (const slide of carousel) {
      const video = mediaUrl(slide?.video_url) || urls(slide?.videos)[0];
      const photo = mediaUrl(slide?.image_url) || mediaUrl(slide?.display_url)
        || urls(slide?.photos)[0] || urls(slide?.images)[0];
      if (video) groups.push(candidate("video", video));
      else if (photo && !slide?.is_video && slide?.media_type !== 2) groups.push(candidate("photo", photo));
      else throw new Error("BRIGHTDATA_INCOMPLETE_CAROUSEL");
    }
    if (groups.length > 20) throw new Error("BRIGHTDATA_INCOMPLETE_CAROUSEL");
    return groups;
  }

  const directVideo = mediaUrl(item.video_url);
  const videos = [...new Set([...(directVideo ? [directVideo] : []), ...urls(item.videos)])];
  const photos = urls(item.photos);
  const imageAlternates = urls(item.images);
  const declaredVideo = isReel || item.is_video === true
    || /^(video|reel|clips)$/i.test(String(item.content_type || item.product_type || ""));
  // A Reel or explicitly single-video post can include photo covers and
  // multiple rendition links. Neither should produce extra Telegram files.
  if (declaredVideo) {
    if (videos.length) return [candidate("video", videos[0])];
    noMedia("video_link_missing_or_unusable", item);
  }
  // 'images' is documented as alternate photo resolutions, not slides.
  const photoCount = Number(item.photos_number);
  const hasKnownPhotoCount = Number.isSafeInteger(photoCount) && photoCount > 0;
  if (hasKnownPhotoCount && photos.length && photos.length < photoCount) {
    throw new Error("BRIGHTDATA_INCOMPLETE_CAROUSEL");
  }
  // Flat videos/photos arrays have no shared ordering for a mixed carousel.
  // Never silently deliver slides out of order or pass a video's cover as media.
  if (videos.length && photos.length) throw new Error("BRIGHTDATA_INCOMPLETE_CAROUSEL");
  if (videos.length > 20 || photos.length > 20) throw new Error("BRIGHTDATA_INCOMPLETE_CAROUSEL");
  if (videos.length) return videos.map(url => candidate("video", url));
  if (photos.length) return photos.map(url => candidate("photo", url));
  if (hasKnownPhotoCount && photoCount > 1) noMedia("incomplete_photo_carousel", item);
  const image = mediaUrl(item.image_url) || imageAlternates[0] || mediaUrl(item.display_url);
  if (image) return [candidate("photo", image)];
  noMedia("media_links_missing_or_unusable", item);
}

function safeJsonScripts(html: string): unknown[] {
  const values: unknown[] = [];
  const pattern = /<script\b[^>]*\bdata-sjs(?:=["'][^"']*["'])?[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    const raw = match[1] || "";
    if (!raw.includes("video") && !raw.includes("xig_polaris_media") && !raw.includes("image_versions2")) continue;
    try {
      values.push(JSON.parse(raw));
    } catch {
      // Ignore malformed script.
    }
  }
  return values;
}

// Reject login cookies if a logged-out Instagram response unexpectedly sets them.
class PublicPostCookieJar extends Map<string, string> {
  override set(name: string, value: string): this {
    if (/^(?:sessionid|ds_user_id)$/i.test(name)) return this;
    return super.set(name, value);
  }
}

// Public posts and Reels never read or send configured Instagram account secrets.
async function resolvePost(
  target: Extract<InstagramTarget, { kind: "post" }>,
): Promise<MediaCandidate[][]> {
  const anonymous: CookieJar = new PublicPostCookieJar();
  const attempts: Array<[string, () => Promise<MediaCandidate[][] | null>]> = [
    ["public/webpage", () => resolveViaPostPage(target, anonymous)],
    ["public/mobile-api", () => resolveViaMobileMediaInfo(target, anonymous)],
  ];
  const diagnostics: string[] = [];
  const failure = (code: string) => new Error(`${code} [${diagnostics.join(",")}]`);
  for (const [name, run] of attempts) {
    let code = "EMPTY";
    let throttle: InstagramThrottle | undefined;
    try {
      const groups = await run();
      if (groups?.length) return groups;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "";
      code = /^INSTAGRAM_[A-Z0-9_]+$/.test(detail) ? detail : "INSTAGRAM_REQUEST_ERROR";
      if (error instanceof InstagramThrottleError) throttle = error.throttle;
    }
    diagnostics.push(`${name}:${code}`);
    // Stop on a restriction rather than trying another route or account.
    if (["INSTAGRAM_RATE_LIMIT_429", "INSTAGRAM_FEEDBACK_REQUIRED",
         "INSTAGRAM_CHALLENGE_REQUIRED", "INSTAGRAM_CONSENT_REQUIRED"].includes(code)) {
      const error = failure(code);
      throw throttle ? new InstagramThrottleError(throttle, error.message) : error;
    }
  }
  // Two explicit login walls are not a malformed post, and do not justify
  // retrying with a personal session or more anonymous endpoints.
  const loginGated = diagnostics.length === attempts.length &&
    diagnostics.every(item => item.endsWith(":INSTAGRAM_LOGIN_REQUIRED"));
  throw failure(loginGated ? "INSTAGRAM_PUBLIC_LOGIN_REQUIRED" : "INSTAGRAM_POST_UNAVAILABLE");
}

function cobaltStoryHeaders(jar: CookieJar): Headers {
  const headers = new Headers({
    "user-agent": WEB_UA,
    "sec-gpc": "1",
    "sec-fetch-site": "same-origin",
    "x-ig-app-id": WEB_APP_ID,
    "x-ig-www-claim": jar.get(IG_WWW_CLAIM_STATE_KEY) || "0",
  });
  const csrf = jar.get("csrftoken");
  if (csrf) headers.set("x-csrftoken", csrf);
  const cookie = cookieHeader(jar);
  if (cookie) headers.set("cookie", cookie);
  return headers;
}

type CobaltStoryResponse = {
  data: any | null;
  status: number;
  finalPath: string;
  contentType: string;
};

async function cobaltStoryJson(
  url: string,
  jar: CookieJar,
  init: { method?: "GET" | "POST"; body?: string } = {},
): Promise<CobaltStoryResponse> {
  const headers = cobaltStoryHeaders(jar);
  if (init.method === "POST") headers.set("content-type", "application/x-www-form-urlencoded");

  let response: Response;
  try {
    response = await fetch(url, {
      method: init.method || "GET",
      headers,
      body: init.body,
      redirect: "follow",
    });
  } catch (error) {
    console.warn("instagram cobalt story request failed", {
      path: new URL(url).pathname,
      detail: error instanceof Error ? error.message : String(error),
    });
    return { data: null, status: 0, finalPath: new URL(url).pathname, contentType: "" };
  }

  absorbSetCookies(response.headers, jar);
  throwForInstagramStatus(response.status);
  const finalUrl = new URL(response.url || url);
  const contentType = response.headers.get("content-type") || "";
  const text = await response.text();

  let data: any | null = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    console.warn("instagram cobalt story non-json", {
      path: new URL(url).pathname,
      status: response.status,
      finalPath: finalUrl.pathname,
      contentType,
    });
  }

  if (!response.ok) {
    console.warn("instagram cobalt story request rejected", {
      path: new URL(url).pathname,
      status: response.status,
      finalPath: finalUrl.pathname,
      contentType,
    });
  }

  return { data, status: response.status, finalPath: finalUrl.pathname, contentType };
}

async function cobaltStoryDtsg(jar: CookieJar): Promise<string | null> {
  const headers = cobaltStoryHeaders(jar);
  let response: Response;
  try {
    response = await fetch("https://www.instagram.com/", {
      headers,
      redirect: "follow",
    });
  } catch (error) {
    console.warn("instagram cobalt story dtsg failed", {
      detail: error instanceof Error ? error.message : String(error),
    });
    return null;
  }

  absorbSetCookies(response.headers, jar);
  throwForInstagramStatus(response.status);
  const html = await response.text();
  const dtsg = extractDtsgToken(html);
  console.log("instagram cobalt story dtsg", {
    status: response.status,
    finalPath: new URL(response.url || "https://www.instagram.com/").pathname,
    found: Boolean(dtsg),
  });
  return dtsg;
}

function userIdFromApiUser(user: any): string | null {
  const id = String(user?.pk || user?.id || user?.profile_id || "");
  return /^\d+$/.test(id) ? id : null;
}

async function cobaltStoryUserId(
  target: Extract<InstagramTarget, { kind: "story" }>,
  jar: CookieJar,
): Promise<string | null> {
  const profile = await cobaltStoryJson(
    `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(target.username)}`,
    jar,
  );
  const profileId = userIdFromApiUser(profile.data?.data?.user || profile.data?.user);
  if (profileId) {
    console.log("instagram cobalt story user resolved", {
      resolver: "web-profile-info",
      status: profile.status,
    });
    return profileId;
  }

  const search = await cobaltStoryJson(
    `https://www.instagram.com/web/search/topsearch/?query=${encodeURIComponent(target.username)}`,
    jar,
  );
  const users = Array.isArray(search.data?.users) ? search.data.users : [];
  const match = users.find(
    (entry: any) => String(entry?.user?.username || "").toLowerCase() === target.username.toLowerCase(),
  );
  const searchId = userIdFromApiUser(match?.user);
  if (searchId) {
    console.log("instagram cobalt story user resolved", {
      resolver: "topsearch-fallback",
      status: search.status,
    });
    return searchId;
  }

  console.warn("instagram cobalt story user unresolved", {
    profileStatus: profile.status,
    profileFinalPath: profile.finalPath,
    searchStatus: search.status,
    searchFinalPath: search.finalPath,
  });
  return null;
}

function findStoryReel(data: any, reelKey: string): any | null {
  const direct = data?.reels?.[reelKey];
  if (direct && typeof direct === "object") return direct;

  const arrays = [
    data?.reels_media,
    data?.data?.xdt_api__v1__feed__reels_media?.reels_media,
  ];
  for (const value of arrays) {
    if (!Array.isArray(value)) continue;
    const exact = value.find((reel: any) => String(reel?.id || reel?.pk || "") === reelKey);
    if (exact) return exact;
    if (value.length === 1) return value[0];
  }
  return null;
}

async function cobaltStoryGraphql(userId: string, jar: CookieJar): Promise<any | null> {
  const dtsg = await cobaltStoryDtsg(jar);
  if (!dtsg) {
    console.warn("instagram cobalt story graphql skipped", { reason: "dtsg-missing", userId });
    return null;
  }

  const body = new URLSearchParams({
    fb_dtsg: dtsg,
    jazoest: "26438",
    variables: JSON.stringify({ reel_ids_arr: [userId] }),
    server_timestamps: "true",
    doc_id: STORY_GRAPHQL_DOC_ID,
  }).toString();

  const response = await cobaltStoryJson(
    "https://www.instagram.com/api/graphql/",
    jar,
    { method: "POST", body },
  );
  const reel = findStoryReel(response.data, userId);
  console.log("instagram cobalt story graphql", {
    status: response.status,
    finalPath: response.finalPath,
    found: Boolean(reel),
    itemCount: Array.isArray(reel?.items) ? reel.items.length : 0,
  });
  return reel;
}

async function cobaltHighlightRest(reelKey: string, jar: CookieJar): Promise<any | null> {
  const response = await cobaltStoryJson(
    `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(reelKey)}`,
    jar,
  );
  const reel = findStoryReel(response.data, reelKey);
  console.log("instagram cobalt highlight rest", {
    status: response.status,
    finalPath: response.finalPath,
    found: Boolean(reel),
  });
  return reel;
}

function mediaGroupsFromStoryReel(reel: any, exactStoryId: string | null): MediaCandidate[][] {
  const items = Array.isArray(reel?.items) ? reel.items : [];
  const selectedItems = exactStoryId
    ? items.filter((item: any) => String(item?.pk || item?.id || "").split("_")[0] === exactStoryId)
    : items;
  const groups: MediaCandidate[][] = [];
  for (const item of selectedItems) groups.push(...candidatesFromProduct(item));
  return groups;
}

async function resolveStory(
  target: Extract<InstagramTarget, { kind: "story" | "highlight" }>,
  env: Env,
): Promise<MediaCandidate[][]> {
  if (!env.INSTAGRAM_SESSIONID?.trim()) throw new Error("INSTAGRAM_STORY_SESSION_REQUIRED");

  const jar = secretCookies(env);

  if (target.kind === "highlight") {
    const reelKey = `highlight:${target.highlightId}`;
    const reel = await cobaltHighlightRest(reelKey, jar);
    if (!reel) throw new Error("INSTAGRAM_STORY_LOGIN_REQUIRED");
    const groups = mediaGroupsFromStoryReel(reel, null);
    if (groups.length) {
      console.log("instagram story resolver success", { resolver: "cobalt-highlight-rest", count: groups.length });
      return groups;
    }
    throw new Error("INSTAGRAM_STORY_LOGIN_REQUIRED");
  }

  const userId = await cobaltStoryUserId(target, jar);
  if (!userId) throw new Error("INSTAGRAM_STORY_USER_NOT_FOUND");

  const reel = await cobaltStoryGraphql(userId, jar);
  if (!reel) throw new Error("INSTAGRAM_STORY_LOGIN_REQUIRED");

  const groups = mediaGroupsFromStoryReel(reel, target.storyId);
  if (groups.length) {
    console.log("instagram story resolver success", { resolver: "cobalt-story-graphql", count: groups.length });
    return groups;
  }

  if (target.storyId) throw new Error("INSTAGRAM_STORY_EXPIRED");
  throw new Error("INSTAGRAM_STORY_LOGIN_REQUIRED");
}

async function probeSize(url: string): Promise<number | null> {
  try {
    const head = await fetch(url, { method: "HEAD", headers: mediaHeaders(), redirect: "follow" });
    if (head.ok) {
      const size = Number(head.headers.get("content-length"));
      if (Number.isSafeInteger(size) && size > 0) return size;
    }
    await head.body?.cancel().catch(() => undefined);
  } catch {
    // Some CDN hosts reject HEAD.
  }

  try {
    const response = await fetch(url, { headers: mediaHeaders("bytes=0-0"), redirect: "follow" });
    const range = response.headers.get("content-range") || "";
    const match = /\/(\d+)$/.exec(range);
    const size = match ? Number(match[1]) : Number(response.headers.get("content-length"));
    await response.body?.cancel().catch(() => undefined);
    return Number.isSafeInteger(size) && size > 0 ? size : null;
  } catch {
    return null;
  }
}

async function chooseCandidate(group: MediaCandidate[], uploadVideo = false): Promise<ResolvedMedia> {
  const sorted = [...group].sort((a, b) => b.width * b.height - a.width * a.height);
  const limit = sorted[0]?.kind === "photo" ? TELEGRAM_PHOTO_URL_LIMIT
    : uploadVideo ? TELEGRAM_VIDEO_UPLOAD_LIMIT : TELEGRAM_VIDEO_URL_LIMIT;
  let unknown: MediaCandidate | null = null;

  for (const candidate of sorted) {
    const size = await probeSize(candidate.url);
    if (size !== null && size <= limit) return { ...candidate, size };
    if (size === null) unknown = candidate;
  }
  if (unknown) return { ...unknown, size: null };
  if (uploadVideo && sorted[0]?.kind === "video") throw new Error("INSTAGRAM_VIDEO_UPLOAD_TOO_LARGE");
  throw new Error(sorted[0]?.kind === "photo" ? "INSTAGRAM_PHOTO_TOO_LARGE" : "INSTAGRAM_VIDEO_TOO_LARGE");
}

async function signValue(secret: string, value: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

async function createMediaProxyUrl(token: string, source: string): Promise<string> {
  const expires = Math.floor(Date.now() / 1000) + MEDIA_LINK_TTL_SECONDS;
  const value = `${expires}.${source}`;
  const signature = await signValue(token, value);
  const url = new URL(`${BASE_URL}/media`);
  url.searchParams.set("exp", String(expires));
  url.searchParams.set("src", source);
  url.searchParams.set("sig", signature);
  return url.toString();
}

function allowedMediaHost(host: string): boolean {
  const value = host.toLowerCase();
  return (
    value === "cdninstagram.com" ||
    value.endsWith(".cdninstagram.com") ||
    value === "fbcdn.net" ||
    value.endsWith(".fbcdn.net") ||
    value === "instagram.com" ||
    value.endsWith(".instagram.com")
  );
}

async function handleMediaProxy(request: Request, env: Env, url: URL): Promise<Response> {
  const expires = Number(url.searchParams.get("exp"));
  const source = url.searchParams.get("src") || "";
  const signature = url.searchParams.get("sig") || "";
  const now = Math.floor(Date.now() / 1000);

  if (!Number.isSafeInteger(expires) || expires < now || expires > now + MEDIA_LINK_TTL_SECONDS + 120) {
    return new Response("Expired", { status: 403 });
  }
  const expected = await signValue(env.BOT_TOKEN, `${expires}.${source}`);
  if (!constantTimeEqual(signature, expected)) return new Response("Forbidden", { status: 403 });

  let sourceUrl: URL;
  try {
    sourceUrl = new URL(source);
  } catch {
    return new Response("Bad media URL", { status: 400 });
  }
  if (sourceUrl.protocol !== "https:" || !allowedMediaHost(sourceUrl.hostname)) {
    return new Response("Bad media host", { status: 400 });
  }

  const upstream = await fetch(sourceUrl.toString(), {
    method: request.method === "HEAD" ? "HEAD" : "GET",
    headers: mediaHeaders(request.headers.get("range")),
    redirect: "follow",
  });
  if (!upstream.ok && upstream.status !== 206) {
    console.warn("instagram media proxy failed", { status: upstream.status, host: sourceUrl.hostname });
    await upstream.body?.cancel().catch(() => undefined);
    return new Response("Instagram media unavailable", { status: 502 });
  }

  const responseHeaders = new Headers();
  for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  if (!responseHeaders.has("content-type")) responseHeaders.set("content-type", "video/mp4");
  responseHeaders.set("cache-control", "private, no-store");
  responseHeaders.set("content-disposition", "inline");

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

async function resolveTarget(target: InstagramTarget, env: Env): Promise<ResolvedMedia[]> {
  let groups: MediaCandidate[][] | null = null;
  if (target.kind !== "post") {
    groups = await resolveStory(target, env);
  } else {
    const provider = env.INSTAGRAM_POST_PROVIDER
      || (env.APIFY_API_TOKEN?.trim() ? "apify" : env.BRIGHTDATA_API_KEY?.trim() ? "brightdata" : undefined);
    if (provider === "apify") {
      if (!env.APIFY_API_TOKEN?.trim()) throw new Error("TOPAPI_AUTH_ERROR");
      groups = await resolvePostWithTopApi(target, env.APIFY_API_TOKEN.trim());
      console.log("instagram post resolver success", { resolver: "topapi" });
    } else if (provider === "brightdata") {
      if (!env.BRIGHTDATA_API_KEY?.trim()) throw new Error("BRIGHTDATA_AUTH_ERROR");
      groups = await resolvePostWithBrightData(target, env.BRIGHTDATA_API_KEY.trim(), env.recordBrightDataExtraction);
      console.log("instagram post resolver success", { resolver: "brightdata" });
    } else {
      // Standalone legacy entry without an API setting uses its direct resolver.
      // Production always supplies the administrator's explicit selection.
      groups = await resolvePost(target);
    }
  }
  const resolved: ResolvedMedia[] = [];
  for (const group of groups) resolved.push(await chooseCandidate(group, target.kind === "post" && Boolean(env.uploadInstagramPost)));
  return resolved;
}

function friendlyError(detail: string, throttle?: InstagramThrottle): string {
  const value = detail.toLowerCase();
  const record = /^(topapi|brightdata)_record_([a-z0-9_]+)$/.exec(value);
  if (record) {
    const provider = record[1] === "topapi" ? "TopAPI" : "Bright Data";
    const code = record[2];
    if (["bucket_rate_limit", "global_rate_limit"].includes(code))
      return `❌ اینستاگرام درخواست‌های استخراج‌کنندهٔ ${provider} را محدود کرده است؛ تلاش خودکار دیگری انجام نشد. [${code}]`;
    if (code === "dead_page")
      return `❌ استخراج‌کنندهٔ ${provider} برای این لینک پاسخ صفحهٔ ناموجود/غیرقابل‌دسترسی گرفته است؛ این پاسخ به‌تنهایی حذف قطعی پست را ثابت نمی‌کند. [${code}]`;
    return `❌ استخراج‌کنندهٔ ${provider} این لینک را دریافت نکرد. کد اعلام‌شده: ${code}؛ توضیح سرویس در لاگ ثبت شد.`;
  }

  if (value.startsWith("topapi_still_running")) return "❌ استخراج TopAPI هنوز در Apify در حال اجراست. برای جلوگیری از هزینه تکراری، اجرای جدیدی شروع نشد.";
  if (value.startsWith("topapi_status_unavailable")) return "❌ اجرای TopAPI شروع شد اما دریافت وضعیت یا فایل خروجی ناموفق بود. در Runs حساب Apify وضعیت همین اجرا را بررسی کن.";
    if (value.startsWith("topapi_timeout")) return "❌ مهلت استخراج TopAPI تمام شد؛ اجرای قبلی ممکن است هنوز در Apify ادامه داشته باشد. از تکرار فوری لینک خودداری کن.";
  if (value.startsWith("topapi_network_error")) return "❌ ارتباط با TopAPI قطع شد یا مسیر شبکه پاسخ نداد؛ برای جلوگیری از پرداخت تکراری، درخواست خودکار تکرار نشد.";
  if (value.startsWith("topapi_auth_error")) return "❌ توکن Apify معتبر نیست یا دسترسی TopAPI فعال نشده است.";
  if (value.startsWith("topapi_quota_or_rate_limit")) return "❌ سهمیه یا محدودیت اجرای TopAPI اجازه استخراج این پست را نمی‌دهد.";
  if (value.startsWith("topapi_invalid_result")) return "❌ خروجی TopAPI قالب معتبر و قابل‌خواندن نداشت؛ لاگ instagram topapi invalid result را بررسی کن.";
  if (value.startsWith("topapi_no_media")) return "❌ TopAPI لینک فایل این پست یا ریلز را برنگرداند.";
  if (value.startsWith("topapi_incomplete_carousel")) return "❌ TopAPI همه اسلایدهای پست چندرسانه‌ای را برنگرداند؛ ارسال ناقص انجام نشد.";
  if (value.startsWith("topapi_wrong_post")) return "❌ TopAPI اطلاعات پست دیگری را برگرداند؛ فایل اشتباه ارسال نشد.";
  if (value.startsWith("topapi_")) return "❌ استخراج TopAPI کامل نشد؛ برای جلوگیری از مصرف دوباره اعتبار، وضعیت اجرا را بررسی کن.";
  if (value.startsWith("brightdata_auth_error")) return "❌ کلید Bright Data معتبر نیست یا به استخراج‌کننده Instagram دسترسی ندارد.";
  if (value.startsWith("brightdata_credits_error")) return "❌ سهمیه یا اعتبار Bright Data تمام شده است.";
  if (value.startsWith("brightdata_rate_limit")) return "❌ Bright Data درخواست‌های API را موقتاً محدود کرده است.";
  if (value.startsWith("brightdata_empty_input")) return "❌ Bright Data ورودی درخواست را خالی تشخیص داد؛ جزئیات پاسخ در لاگ ثبت شد.";
  if (value.startsWith("brightdata_minimum_inputs")) return "❌ Bright Data برای این استخراج‌کننده تعداد ورودی بیشتری می‌خواهد؛ جزئیات پاسخ در لاگ ثبت شد.";
  if (value.startsWith("brightdata_request_rejected")) return "❌ Bright Data درخواست را رد کرد؛ علت اعلام‌شدهٔ سرویس در لاگ instagram brightdata rejected ثبت شد.";
  if (value.startsWith("brightdata_invalid_request")) return "❌ Bright Data قالب درخواست Instagram را نپذیرفت؛ کد HTTP و code را در لاگ بررسی کن.";
  if (value.startsWith("brightdata_dataset_unavailable")) return "❌ شناسه یا دسترسی Dataset اینستاگرام در Bright Data معتبر نیست.";
  if (value.startsWith("brightdata_provider_error")) return "❌ خود Bright Data دریافت این پست را رد کرد؛ برای جزئیات به نتیجه استخراج در داشبورد Bright Data مراجعه کن.";
  if (value.startsWith("brightdata_pending")) return "❌ استخراج Bright Data هنوز تمام نشده؛ برای جلوگیری از مصرف دوباره سهمیه، درخواست را فوراً تکرار نکن.";
  if (value.startsWith("brightdata_incomplete_carousel")) return "❌ Bright Data ترتیب یا همه فایل‌های پست چندرسانه‌ای را برنگرداند؛ دانلود ناقص ارسال نشد.";
  if (value.startsWith("brightdata_wrong_post")) return "❌ Bright Data اطلاعات لینک دیگری را برگرداند؛ برای جلوگیری از ارسال فایل اشتباه، دانلود متوقف شد.";
  if (value.startsWith("brightdata_no_media")) return "❌ Bright Data لینک فایل این پست را برنگرداند.";
  if (value.startsWith("brightdata_")) return "❌ ارتباط با سرویس Bright Data یا دریافت نتیجه کامل نشد.";
  if (value.startsWith("instagram_session_challenge_required")) {
    return "❌ حساب اینستاگرام متصل نیاز به تأیید امنیتی دارد؛ ابتدا در خود اینستاگرام تأیید شود.";
  }
  if (value.startsWith("instagram_session_consent_required")) {
    return "❌ اینستاگرام برای حساب متصل پذیرش شرایط می‌خواهد؛ این مرحله باید داخل خود اینستاگرام کامل شود.";
  }
  if (value.startsWith("instagram_session_login_required")) {
    return "❌ اینستاگرام نشست حساب متصل را برای دریافت این پست نپذیرفت؛ ورود حساب و دسترسی آن به پست باید بررسی شود.";
  }
  if (value.startsWith("instagram_public_login_required")) {
    return "❌ اینستاگرام اطلاعات این پست یا ریلز را بدون ورود در اختیار دانلودر قرار نداد؛ ممکن است دسترسی ناشناس از سرور محدود باشد. از سشن شخصی استفاده نشده.";
  }
  if (value.startsWith("instagram_post_unavailable")) {
    return "❌ اطلاعات قابل دانلود این پست از اینستاگرام دریافت نشد؛ دوباره امتحان کن.";
  }
  if (value.includes("rate_limit_429")) {
    return throttle?.retryAfterSeconds
      ? `❌ اینستاگرام دریافت محتوا را موقتاً محدود کرده؛ حداقل ${throttle.retryAfterSeconds} ثانیه بعد دوباره امتحان کن.`
      : "❌ اینستاگرام دریافت محتوا را موقتاً محدود کرده؛ زمان دقیق رفع محدودیت اعلام نشده است.";
  }
  if (value.includes("feedback_required")) return "❌ اینستاگرام این درخواست را به دلیل محدودیت فعالیت نپذیرفت؛ وضعیت حساب و دسترسی آن باید بررسی شود.";
  if (value.includes("access_403")) {
    return "❌ Instagram یکی از مسیرهای دانلود رو با 403 بست؛ مسیرهای بعدی هم جواب ندادن.";
  }
  if (value.includes("story_session_required")) {
    return "❌ برای دانلود Story باید Session اینستاگرام به Cloudflare وصل باشه.";
  }
  if (value.includes("story_user_not_found")) {
    return "❌ نتونستم شناسه‌ی این اکانت رو برای Story پیدا کنم. لاگ story user resolver رو بفرست.";
  }
  if (value.includes("story_login_required") || value.includes("login_required")) {
    return "❌ Instagram برای این Story/Highlight لاگین معتبر می‌خواد یا همه‌ی مسیرهای Session رو رد کرده.";
  }
  if (value.includes("story_expired")) {
    return "❌ این Story دیگه در دسترس نیست یا منقضی شده.";
  }
  if (value.includes("video_upload_too_large")) return "❌ حجم ویدیو از سقف ارسال ۲ گیگابایت بیشتر است.";
  if (value.includes("too_large") || value.includes("too big")) {
    return "❌ حجم این فایل برای ارسال مستقیم با Bot API تلگرام زیادی بالاست.";
  }
  if (value.includes("wrong file identifier/http url specified") || value.includes("failed to get http url content")) {
    return "❌ فایل پیدا شد، ولی Telegram نتونست اون رو از Worker بگیره.";
  }
  if (value.includes("no_media")) return "❌ توی این لینک فایل قابل دانلود پیدا نکردم.";
  return `❌ دانلود Instagram شکست خورد: ${detail.slice(0, 140)}`;
}

// The existing Telegram delivery path is shared with durable Instagram
// post resolution. Never duplicate its caching, media order, or usage logic.
export async function sendInstagramPostDirect(
  env: Env,
  target: Extract<InstagramTarget, { kind: "post" }>,
  message: Pick<TelegramMessage, "chat" | "message_id" | "from">,
  media: ResolvedMedia[],
  historyKey: string,
  publicCache = true,
  privateDm = false,
): Promise<number> {
  const history = { key: historyKey };
  let delivered = 0;
  const files: CachedTelegramPost["files"] = [];
    for (let index = 0; index < media.length; index++) {
      const item = media[index];
      const proxyUrl = privateDm ? item.url : await createMediaProxyUrl(env.BOT_TOKEN, item.url);
      const caption = media.length > 1 ? `Instagram • ${index + 1}/${media.length}` : "Instagram";

      const sendFile = (method: string, data: Record<string, unknown>, cachedSize?: number) =>
        sendWithinAllowance(env, message.from?.id || message.chat.id, cachedSize || item.size || (item.kind === "photo" ? 5_000_000 : 20_000_000),
          () => telegramCall<TelegramMessage>(env.BOT_TOKEN, method, data), telegramMediaBytes, currentLanguage(), message.chat.id);
      let usageSent: unknown;
      let usageCached = false;
      let usageBytes: number | undefined;
      if (item.kind === "photo") {
        const key = target.kind === "post" && !privateDm ? instagramFileCacheKey(target.shortcode,index,"photo",publicCache) : undefined;
        const cached = key ? await telegramFileCache(env,"get",key) : null;
        const payload = {
          chat_id: message.chat.id,
          photo: cached?.method === "sendPhoto" ? cached.fileId : proxyUrl,
          caption,
          reply_parameters: index === 0 && message.message_id > 0 ? { message_id: message.message_id, allow_sending_without_reply: true } : undefined,
        };
        usageCached = cached?.method === "sendPhoto";
        usageBytes = cached?.fileSize;
        const reference = usageCached ? cached?.sourceMessage : undefined;
        let sent: TelegramMessage;
        try { sent = await sendFile(reference ? "copyMessage" : "sendPhoto", reference
          ? {chat_id:payload.chat_id,caption,reply_parameters:payload.reply_parameters,from_chat_id:reference.chatId,message_id:reference.messageId} : payload, usageBytes); }
        catch(error) {
          if (!usageCached || !/wrong.*file|file.*(?:invalid|expired)|file_reference|failed to get.*file|message to copy not found|message can't be copied|message_id_invalid/i.test(String(error))) throw error;
          await telegramFileCache(env,"delete",key!); usageCached = false;
          sent = await sendFile("sendPhoto",{...payload,photo:proxyUrl});
        }
        usageSent = sent;
        const photo = sent.photo?.at(-1);
        const file = photo?.file_id ? {method:"sendPhoto" as const,fileId:photo.file_id,data:{caption},fileSize:photo.file_size || item.size || undefined}
          : usageCached && cached ? {...cached,data:{caption}} : null;
        if (key && file) {
          await telegramFileCache(env,"put",key,file); files.push({...file,index});
        }
      } else {
        const cacheKey = target.kind === "post" && !privateDm ? instagramFileCacheKey(target.shortcode,index,"video",publicCache) : undefined;
        // An old owner-bound ID is reused only after the existing source resolver succeeded.
        const cached = cacheKey ? await telegramFileCache(env,"get",cacheKey) || await telegramFileCache(env,"get",`ig:${message.from?.id || message.chat.id}:${target.shortcode}:${index}:video`) : null;
        const payload = {
          chat_id: message.chat.id,
          video: cached?.method === "sendVideo" ? cached.fileId : proxyUrl,
          caption,
          width: item.width || undefined,
          height: item.height || undefined,
          supports_streaming: true,
          reply_markup: target.kind === "post" && !privateDm && message.from?.id ? { inline_keyboard: [[{
            text: "🎵 فقط صدا", callback_data: `iga|p|${target.shortcode}|${index}|${message.from.id}`,
          }, { text: "🔎 پیداکردن آهنگ", callback_data: `igm|p|${target.shortcode}|${index}|${message.from.id}` }], await instagramSubtitleEntry(env, message.from.id, message.chat.id, "p", target.shortcode, index)].filter(row => row.length) } : undefined,
          reply_parameters: index === 0 && message.message_id > 0 ? { message_id: message.message_id, allow_sending_without_reply: true } : undefined,
        };
        usageCached = Boolean(cached?.method === "sendVideo");
        let sent: TelegramMessage;
        try { sent = await sendFile("sendVideo", payload, cached?.fileSize); }
        catch (error) {
          if (!cached || !/wrong.*file|file.*(?:invalid|expired)|file_reference|failed to get.*file/i.test(String(error))) throw error;
          usageCached = false;
          await telegramFileCache(env, "delete", cacheKey!);
          sent = await sendFile("sendVideo", { ...payload, video: proxyUrl });
        }
        usageSent = sent;
        if (cacheKey && sent.video?.file_id) {
          const file = {method:"sendVideo" as const,fileId:sent.video.file_id,data:{caption,supports_streaming:true},fileSize:sent.video.file_size || item.size || undefined};
          await telegramFileCache(env,"put",cacheKey,file); files.push({...file,index});
        }
      }
      await recordMediaDelivery(env, message.from?.id || message.chat.id, message.chat.id, usageSent, usageCached, usageBytes, item.kind === "video" ? {source:"Instagram",downloadKey:historyKey} : undefined);
      delivered++;
      if (env.ADMIN_STATS) await recordSuccessfulDelivery(env as AdminStatsEnv, `${history.key}:${index}`);
    }

  if (!privateDm && publicCache && target.kind === "post" && files.length === media.length) await telegramPostCache(env,"put",instagramPostCacheKey(target.shortcode),{kind:"post",files});

  return delivered;
}

export async function resolveInstagramPostForWorkflow(
  url: string, shortcode: string, env: Env,
): Promise<ResolvedMedia[]> {
  const target = parseInstagramTarget(url);
  if (!target || target.kind !== "post" || target.shortcode !== shortcode)
    throw new Error("INSTAGRAM_WRONG_POST");
  // Let the already existing large-file uploader choose media up to 2 GB.
  // The hook is a capability flag during probing and is never called here.
  const media = await resolveTarget(target, { ...env, uploadInstagramPost: async () => {
    throw new Error("INSTAGRAM_UNEXPECTED_UPLOAD");
  } });
  if (!media.length) throw new Error("INSTAGRAM_NO_MEDIA");
  return media;
}

export function instagramPostFriendlyError(error: unknown): string {
  const detail = error instanceof Error ? error.message : "INSTAGRAM_UNKNOWN_FAILURE";
  return friendlyError(detail);
}

async function handleTelegramWebhook(request: Request, env: Env): Promise<Response> {
  if (!env.WEBHOOK_SECRET || request.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return new Response("Bad Request", { status: 400 });
  }

  const message = update.message;
  if (!message) return Response.json({ ok: true });
  const text = (message.text || message.caption || "").trim();

  if (text === "/start" || text.startsWith("/start ")) {
    await telegramCall(env.BOT_TOKEN, "sendMessage", {
      chat_id: message.chat.id,
      text: "لینک Reel، پست ویدیویی یا Story اینستاگرام رو بفرست؛ فایلش رو همین‌جا می‌فرستم ⚡️",
    });
    return Response.json({ ok: true });
  }

  const target = parseInstagramTarget(text);
  if (!target) {
    await telegramCall(env.BOT_TOKEN, "sendMessage", {
      chat_id: message.chat.id,
      text: /https?:\/\//i.test(text) ? "❌ این لینک معتبر یا قابل پشتیبانی نیست؛ لینک کامل و مستقیم محتوا را بفرست." : "یه لینک معتبر Instagram بفرست 👇",
      reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
    });
    return Response.json({ ok: true });
  }

  const history = { key: `ig:${message.chat.id}:${message.message_id}:${message.from?.id || message.chat.id}`,
    userId: message.from?.id || message.chat.id, source: `Instagram ${target.kind}`, request: target.url };
  let delivered = 0;
  await recordDownload(env, { ...history, status: "processing" });
  let statusMessageId: number | undefined;
  try {
    // TopAPI runs inside the durable download Workflow, with an ID stable per
    // message. The Workflow itself sends the status once so webhook redelivery
    // cannot duplicate status messages or costly provider requests.
    if (target.kind === "post" && env.queueInstagramPost) {
      await env.queueInstagramPost({ shortcode: target.shortcode, url: target.url,
        chatId: message.chat.id, requestMessageId: message.message_id,
        userId: message.from?.id || message.chat.id });
      return Response.json({ ok: true });
    }

    const status = await telegramCall<TelegramMessage>(env.BOT_TOKEN, "sendMessage", {
      chat_id: message.chat.id,
      text: "⏳ لینک اینستاگرام رو گرفتم، دارم فایل رو آماده می‌کنم…",
      reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
    });
    statusMessageId = status.message_id;

    const media = await resolveTarget(target, env);
    if (!media.length) throw new Error("INSTAGRAM_NO_MEDIA");

    // Hand off the entire ordered post before publishing any item. Small posts
    // retain URL delivery; unknown video sizes need the bounded file uploader.
    if (target.kind === "post" && env.uploadInstagramPost && media.some(item =>
      item.kind === "video" && (item.size === null || item.size > TELEGRAM_VIDEO_URL_LIMIT))) {
      await env.uploadInstagramPost({ shortcode: target.shortcode, url: target.url,
        chatId: message.chat.id, requestMessageId: message.message_id,
        userId: message.from?.id || message.chat.id, statusMessageId, media });
      return Response.json({ ok: true });
    }

    delivered = await sendInstagramPostDirect(env, target as Extract<InstagramTarget, { kind: "post" }>,
      message, media, history.key);
    await recordDownload(env, { ...history, status: "success", delivered });

    if (statusMessageId) {
      await safeTelegramCall(env.BOT_TOKEN, "deleteMessage", {
        chat_id: message.chat.id,
        message_id: statusMessageId,
      });
    }
  } catch (error) {
    await recordDownload(env, { ...history, status: delivered ? "partial" : "failed", delivered, detail: "دریافت یا ارسال کامل محتوا تأیید نشد." });
    if (acknowledgeKickedChat(error)) return Response.json({ ok: true });
    const detail = error instanceof Error ? error.message : String(error);
    const throttle = error instanceof InstagramThrottleError ? error.throttle : undefined;
    console.error("instagram download failed", { target: target.kind, detail, ...(throttle ? { throttle } : {}) });
    const friendly = friendlyError(detail, throttle);
    if (statusMessageId) {
      await safeTelegramCall(env.BOT_TOKEN, "editMessageText", {
        chat_id: message.chat.id,
        message_id: statusMessageId,
        text: friendly, _errorDetail: detail,
      });
    } else {
      await safeTelegramCall(env.BOT_TOKEN, "sendMessage", {
        chat_id: message.chat.id,
        text: friendly, _errorDetail: detail,
        reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
      });
    }
  }

  return Response.json({ ok: true });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return new Response(
        JSON.stringify({
          ok: true,
          service: "telegram-instagram-downloader",
          mode: "cloudflare-only",
          resolver: "instagram-multistrategy-v11-cobalt-story-graphql",
          botConfigured: Boolean(env.BOT_TOKEN),
          webhookSecretConfigured: Boolean(env.WEBHOOK_SECRET),
          instagramSessionConfigured: Boolean(env.INSTAGRAM_SESSIONID?.trim()),
          instagramMidConfigured: Boolean(env.INSTAGRAM_MID?.trim()),
          instagramIgDidConfigured: Boolean(env.INSTAGRAM_IG_DID?.trim()),
        }),
        { headers: JSON_HEADERS },
      );
    }

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("Telegram Instagram Downloader is running on Cloudflare.");
    }

    if (request.method === "POST" && url.pathname === "/telegram/webhook") {
      try { return await handleTelegramWebhook(request, env); } catch (error) {
        if (acknowledgeKickedChat(error)) return Response.json({ ok: true });
        throw error;
      }
    }

    if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/media") {
      return handleMediaProxy(request, env, url);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
