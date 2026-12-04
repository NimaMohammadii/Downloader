import { instagramDmDeliveryGate, instagramDmStart, resolveInstagramDm, type InstagramDm } from "./zernio-instagram";
import { billingAction, billingEnabled, billingNotice, finishUsage, holdUsage, sendWithinAllowance } from "./billing";
import type { BillingAccount } from "./billing-store";
import { cacheSource } from "./cache-usage";
import { telegramPostCache, instagramFileCacheKey, instagramPostCacheKey, type TelegramCacheValue } from "./telegram-file-cache";
import { youtubeCatalogCache } from "./youtube-catalog";
import { startMessage } from "./start-message";
import { handleAdminUserSearchReply } from "./main";
import { sendVideoDownloadWidget, updateVideoDownloadWidget } from "./video-download-widget";
import { withUserLanguage, userLanguage, currentLanguage, isLanguage, type Language } from "./localization";
import { isSubtitleLanguage, subtitleName, subtitleButtons, subtitleState, instagramSubtitleEntry, SUBTITLE_LOCK_NOTICE, type SubtitleLanguage, type SubtitleMenu, type SubtitleButton } from "./youtube-subtitles";
import type { SubtitleCharge } from "./subtitle-usage";
import { parseBandcampUrl, bandcampFailureDiagnostic, bandcampOptions, type BandcampInput, type BandcampOption } from "./bandcamp";
import { parseRedditUrl, type RedditInput } from "./reddit";
import { Container, getContainer } from "@cloudflare/containers";
import {
  DurableObject,
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import storyWorker, { resolveInstagramSessionPost, instagramSessionFailure, startInstagramStoryRun, readInstagramStoryRun, sendResolvedStory, parseStoryTarget, type StoryTarget, instagramProfileStories, parseInstagramProfileCommand, parseInstagramVideoTarget, parseInstagramAudioTarget, resolveInstagramVideo, instagramVideoErrorText, type InstagramVideoTarget, type InstagramVideoSource } from "./story-main";
import { instagramProfilePage, instagramProfilePostMedia, instagramProfileErrorText,
  resolveInstagramPostForWorkflow, sendInstagramPostDirect, instagramPostFriendlyError,
  type InstagramPostUpload } from "./index";
import {
  telegramTextMotion,
  telegramCustomEmoji,
  ADMIN_USER_ID,
  isAdmin,
  instagramApiSettings,
  recordBrightDataExtraction,
  instagramApiToken,
  type InstagramApiSelection,
  type ApifyAccount,
  type InstagramApiSecrets,
  recordSuccessfulDelivery,
  recordUserActivity,
  recordDownload,
  recordUsage,
  recordMediaDelivery,
  telegramMediaBytes,
  type UsageSample,
  type ContainerRun,
  type MediaUsage,
  isInstagramDownloadLink,
  type DownloadRecord,
  type DownloadStatus,
  telegramFileCache,
  type AdminStatsEnv,
  type TrackedUser,
} from "./admin";

export { AdminStatsStore } from "./admin";

const SUPPORTED_QUALITIES = [360, 480, 720, 1080] as const;
type YoutubeQuality = (typeof SUPPORTED_QUALITIES)[number];
type YoutubeAudioMode = "low" | "hq";
type RecognitionInput = { fileId: string; fileSize?: number };
type PlaylistInput = { url: string; start: number; end: number };
type SocialInput = { platform: "x" | "pinterest" | "tiktok" | "soundcloud" | "aparat"; url: string; audioOnly?: boolean; itemIndex?: number };
type MediaSource = InstagramVideoSource & { reddit?: RedditInput; bandcamp?: BandcampInput; recognition?: RecognitionInput; playlist?: PlaylistInput; social?: SocialInput;
  instagramPost?: Pick<InstagramPostUpload, "shortcode" | "storyId" | "media"> & { subtitleIndex?: number; privateDm?: boolean } };
const RECOGNITION_FILE_LIMIT = 20_000_000;

type YoutubeDownloadJob = {
  language?: Language; // Presentation language captured with the original user request.
  id: string;
  containerIndex?: number;
  chatId: number;
  requestMessageId: number;
  userId: number;
  url: string;
  source?: "pornhub";
  quality?: YoutubeQuality;
  audioMode?: YoutubeAudioMode;
  subtitle?: SubtitleLanguage;
  mediaSubtitleChosen?: boolean;
  subtitlePostIndex?: number;
  statusMessageId?: number;
  downloadWidget?: { threadId?: number };
  instagram?: InstagramVideoTarget;
  instagramPost?: InstagramPostUpload;
  instagramPostRequest?: { shortcode: string };
  instagramDm?: InstagramDm;
  publicInstagramCache?: boolean; // Set only after the anonymous/public provider succeeds.
  sharedCacheVersion?: 1; // New fast-cache steps must never replay already-running legacy jobs.
  apifyAccount?: ApifyAccount; // In-flight jobs from before per-purpose settings.
  instagramApi?: InstagramApiSelection;
  instagramProfile?: { username: string; kind?: "posts" | "story"; target?: StoryTarget };
  instagramProfileParent?: { id: string; eventType: string };
  bandcamp?: BandcampInput;
  reddit?: RedditInput;
  recognition?: RecognitionInput;
  playlist?: PlaylistInput;
  social?: SocialInput;
};

type Env = AdminStatsEnv & InstagramApiSecrets & {
  BOT_TOKEN: string;
  ZERNIO_API?: string;
  WEBHOOK_SECRET?: string;
  API_ID?: string;
  API_HASH?: string;
  ELEVEN_API?: string;
  GPT_API?: string;
  PINTEREST_COOKIES?: string;
  REDDIT_COOKIES?: string;
  YOUTUBE_COOKIES?: string;
  YOUTUBE_DOWNLOAD_WORKFLOW: Workflow<YoutubeDownloadJob>;
  YOUTUBE_DOWNLOADER_CONTAINER: DurableObjectNamespace<YoutubeDownloaderContainer>;
  DOWNLOAD_POOL: DurableObjectNamespace<DownloadPool>;
  INSTAGRAM_SESSIONID?: string;
  INSTAGRAM_CSRFTOKEN?: string;
  INSTAGRAM_DS_USER_ID?: string;
  INSTAGRAM_MID?: string;
  INSTAGRAM_IG_DID?: string;
  BRIGHTDATA_API_KEY?: string;
  APIFY_API_TOKEN?: string;
};

type TelegramUser = {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
};

type TelegramMessage = {
  message_id: number;
  message_thread_id?: number;
  chat: { id: number; type?: string };
  from?: TelegramUser;
  text?: string;
  caption?: string;
  voice?: TelegramMedia;
  audio?: TelegramMedia;
  video?: TelegramMedia;
  video_note?: TelegramMedia;
  document?: TelegramMedia;
  reply_markup?: { inline_keyboard: SubtitleButton[][] };
  reply_to_message?: TelegramMessage;
};

type TelegramMedia = { file_id: string; file_size?: number; mime_type?: string; file_name?: string };

type TelegramCallbackQuery = {
  id: string;
  from: TelegramUser;
  data?: string;
  message?: TelegramMessage;
};

type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
};

type TelegramApiResponse<T> = {
  ok: boolean;
  result?: T;
  description?: string;
};

type ContainerResult = {
  ok: boolean;
  bandcampOptions?: BandcampOption[];
  bandcampStage?: "options" | "prepared";
  partial?: boolean;
  message?: string;
  title?: string;
  parts?: number;
  quality?: number;
  audioMode?: YoutubeAudioMode;
  errorCode?: string;
  diagnostic?: string;
  phase?: string;
  errorType?: string;
  rpcMethod?: string;
  rpcCode?: number;
  retryAfterSeconds?: number;
  retrySafe?: boolean;
};

type YoutubeFileSize = { bytes: number; estimated: boolean };

type YoutubeMetadataResult = {
  ok: boolean;
  message?: string;
  title?: string;
  videoId?: string;
  qualities?: number[];
  audioAvailable?: boolean;
  sizes?: Record<string, YoutubeFileSize>;
};

type ParsedQualityCallback = {
  videoId: string;
  requestMessageId: number;
  userId: number;
  quality?: YoutubeQuality;
  audioMode?: YoutubeAudioMode;
};


const POOL_INSTANCES = 20;
const JOBS_PER_CONTAINER = 5;
type PoolLease = { instance: number; token: string; until: number };

// Admission only: no waiting list, alarms, polling, or additional Container.
// Persist assignments so Workflow replays and stop callbacks find the same host.
export class DownloadPool extends DurableObject<Env> {
  async acquire(id: string): Promise<PoolLease | null> {
    return this.ctx.storage.transaction(async storage => {
      const jobs = await storage.get<Record<string, PoolLease>>("jobs") || {};
      const now = Date.now();
      for (const [key, lease] of Object.entries(jobs)) if (lease.until <= now) delete jobs[key];
      if (jobs[id]) return jobs[id];
      const counts = Array<number>(POOL_INSTANCES).fill(0);
      for (const lease of Object.values(jobs)) counts[lease.instance]++;
      // Pack live work first, avoiding twenty cold boots for a small burst.
      let instance = counts.findIndex(count => count > 0 && count < JOBS_PER_CONTAINER);
      if (instance < 0) instance = counts.indexOf(0);
      if (instance < 0) return null;
      const lease = { instance, token: crypto.randomUUID(), until: now + 4 * 60 * 60 * 1000 };
      jobs[id] = lease;
      await storage.put("jobs", jobs);
      return lease;
    });
  }

  async lookup(id: string): Promise<PoolLease | null> {
    const jobs = await this.ctx.storage.get<Record<string, PoolLease>>("jobs") || {};
    return jobs[id]?.until > Date.now() ? jobs[id] : null;
  }

  async release(id: string, token: string): Promise<void> {
    await this.ctx.storage.transaction(async storage => {
      const jobs = await storage.get<Record<string, PoolLease>>("jobs") || {};
      if (jobs[id]?.token !== token) return;
      delete jobs[id];
      await storage.put("jobs", jobs);
    });
  }
}

function downloadPool(env: Env) {
  return env.DOWNLOAD_POOL.getByName("downloads-v1");
}

function pooledContainer(env: Env, job: Pick<YoutubeDownloadJob, "containerIndex">) {
  if (!Number.isInteger(job.containerIndex) || job.containerIndex! < 0 || job.containerIndex! >= POOL_INSTANCES) throw new Error("DOWNLOAD_POOL_ASSIGNMENT");
  return getContainer(env.YOUTUBE_DOWNLOADER_CONTAINER, `download-pool-v1-${job.containerIndex}`);
}

export class YoutubeDownloaderContainer extends Container<Env> {
  defaultPort = 8080;
  sleepAfter: string | number = "5m";
  enableInternet = true;
  envVars: Record<string, string> = {
    API_ID: this.env.API_ID || "", API_HASH: this.env.API_HASH || "",
    YOUTUBE_COOKIES: this.env.YOUTUBE_COOKIES || "",
  };
  private starting?: Promise<void>;
  private idleShutdownRequested = false;

  override async onStart(): Promise<void> {
    this.idleShutdownRequested = false;
    await this.trackContainerRun(false);
  }

  private async trackContainerRun(stopped: boolean): Promise<void> {
    try {
      const saved = await this.ctx.storage.get<ContainerRun>("adminUsageRun");
      if (stopped && !saved) return;
      const run: ContainerRun = stopped ? { ...saved!, end: saved!.end ?? Date.now() }
        : saved?.end === null ? saved : { key: `run:${crypto.randomUUID()}`, start: Date.now(), end: null };
      await this.ctx.storage.put("adminUsageRun", run);
      // Retry the previous closed run too, in case its stop report was lost.
      await recordUsage(this.env, [], [], !stopped && saved?.end != null ? [saved, run] : [run]);
    } catch { console.warn("container lifecycle stats unavailable"); }
  }

  async refreshUsage(): Promise<void> {
    // Read the existing process directly: never start a stopped container or
    // renew its activity timeout merely because an admin opened a report.
    if (!this.ctx.container?.running) return;
    try {
      const response = await this.ctx.container.getTcpPort(8080).fetch("http://container/admin-usage", { signal: AbortSignal.timeout(1500) });
      if (!response.ok) return;
      const body = await response.json() as { samples: UsageSample[]; deliveries: MediaUsage[]; subtitleCharges?: SubtitleCharge[] };
      await recordUsage(this.env, body.samples, body.deliveries, [], body.subtitleCharges);
    } catch { /* Last persisted samples remain available during a restart. */ }
  }

  async startShared(index: number): Promise<void> {
    if (!Number.isInteger(index) || index < 0 || index >= POOL_INSTANCES) throw new Error("DOWNLOAD_POOL_ASSIGNMENT");
    if (!this.starting) {
      this.starting = (async () => {
        const tag = await this.sessionTag();
        const saved = await this.ctx.storage.get<{ tag: string; session: string }>("telegramSession");
        this.envVars = { ...this.envVars,
          TELEGRAM_BOT_SESSION: saved?.tag === tag ? saved.session : "",
          ADMIN_USAGE_URL: `https://downloader.vexaagent.workers.dev/container-usage/${index}`,
          ADMIN_USAGE_TOKEN: await instagramSignature(this.env.BOT_TOKEN, `usage:${index}`),
          TELEGRAM_SESSION_URL: `https://downloader.vexaagent.workers.dev/telegram-session/${index}`,
          TELEGRAM_SESSION_TOKEN: await instagramSignature(this.env.BOT_TOKEN, `telegram-session:${index}:${this.env.API_ID}:${this.env.API_HASH}`),
        };
        await this.startAndWaitForPorts({
          ports: [8080],
          cancellationOptions: { instanceGetTimeoutMS: 45_000, portReadyTimeoutMS: 60_000 },
        });
      })().finally(() => { this.starting = undefined; });
    }
    await this.starting;
  }

  private sessionTag(): Promise<string> {
    return instagramSignature(this.env.BOT_TOKEN, `telegram-session-config:${this.env.API_ID}:${this.env.API_HASH}`);
  }

  async saveTelegramSession(session: string): Promise<void> {
    if (!/^1[A-Za-z0-9_=-]{300,500}$/.test(session)) throw new Error("Invalid Telegram session");
    await this.ctx.storage.put("telegramSession", { tag: await this.sessionTag(), session });
  }

  async instagramRequest(action: string, payload: Record<string, unknown>): Promise<ContainerResult> {
    if (!["start", "stop", "send", "cleanup"].includes(action)) throw new Error("IG_ACTION");
    // Cleanup must not start a fresh instance after a crash or rollout.
    if (action === "cleanup" && !this.ctx.container?.running) return { ok: true };
    if (action === "start") {
      await this.ctx.storage.transaction(async storage => {
        const jobs = await storage.get<Record<string, number>>("instagramJobs") || {};
        jobs[String(payload.id)] = Date.now() + 3 * 60 * 60 * 1000;
        await storage.put("instagramJobs", jobs);
      });
    }
    const pinterest = action === "start" && (payload.source as MediaSource | undefined)?.social?.platform === "pinterest";
    // Read the current Worker secret for each job; a running Container keeps
    // its startup environment even after a secret is replaced or removed.
    const reddit = action === "start" && Boolean((payload.source as MediaSource | undefined)?.reddit);
    const requestPayload = reddit ? { ...payload, redditCookies: this.env.REDDIT_COOKIES || "" }
      : pinterest ? { ...payload, pinterestCookies: this.env.PINTEREST_COOKIES || "" } : payload;
    if (pinterest) console.info("pinterest session supplied", { configured: Boolean(this.env.PINTEREST_COOKIES?.trim()) });
    const response = await this.containerFetch(`http://container/instagram/${action}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(requestPayload),
    });
    if (!response.ok) throw new Error(`IG_CONTAINER_${response.status}`);
    return response.json() as Promise<ContainerResult>;
  }

  async releaseInstagram(id: string): Promise<void> {
    await this.ctx.storage.transaction(async storage => {
      const jobs = await storage.get<Record<string, number>>("instagramJobs") || {};
      delete jobs[id];
      await storage.put("instagramJobs", jobs);
    });
    this.sleepAfter = "5m";
    this.renewActivityTimeout();
  }

  override async onActivityExpired(): Promise<void> {
    const jobs = await this.ctx.storage.get<Record<string, number>>("instagramJobs") || {};
    const until = Math.max(0, ...Object.values(jobs));
    if (until > Date.now()) {
      this.sleepAfter = Math.ceil((until - Date.now()) / 1000);
      this.renewActivityTimeout();
      return;
    }
    // The Python HTTP server runs as PID 1 without a SIGTERM handler. The
    // default stop() only signals it and can leave idle instances occupying
    // capacity. The SDK excludes in-flight HTTP requests before this hook;
    // the lease above separately protects background capture/preparation.
    this.idleShutdownRequested = true;
    try {
      await this.destroy();
    } catch (error) {
      this.idleShutdownRequested = false;
      throw error;
    }
  }

  private async instagramInterrupted(): Promise<boolean> {
    const jobs = await this.ctx.storage.get<Record<string, number>>("instagramJobs") || {};
    const active = Object.entries(jobs).filter(([, until]) => until > Date.now());
    await Promise.allSettled(active.map(async ([id]) => {
      const instance = await this.env.YOUTUBE_DOWNLOAD_WORKFLOW.get(id);
      await instance.sendEvent({ type: "instagram-ready", payload: { ok: false, message: "❌ سرور هنگام دریافت فایل ری‌استارت شد؛ درخواست کامل نشد. دوباره درخواست را بفرست." } });
    }));
    return active.length > 0;
  }

  override async onStop(): Promise<void> {
    await this.trackContainerRun(true);
    await this.instagramInterrupted();
  }
  override async onError(error: unknown): Promise<void> {
    const idleShutdownRequested = this.idleShutdownRequested;
    this.idleShutdownRequested = false;
    if (!this.ctx.container?.running) await this.trackContainerRun(true);
    if (await this.instagramInterrupted()) return;
    const message = error instanceof Error ? error.message : String(error);
    if (idleShutdownRequested && message === "The RPC call destroy() was called") {
      console.info("container stopped after idle timeout", { sleepAfter: this.sleepAfter });
      return;
    }
    super.onError(error);
  }
}

async function instagramSignature(token: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return [...new Uint8Array(signature)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function equalSignature(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function mediaSubtitleContext(env: Env, job: YoutubeDownloadJob): Promise<Record<string, unknown>> {
  if (!job.subtitle) return {};
  const platform = job.social?.platform === "pinterest" ? "pinterest" : "instagram";
  const identity = (job.social?.url || job.instagramPost?.url || job.url || JSON.stringify(job.instagram)) + (job.subtitlePostIndex !== undefined ? `#${job.subtitlePostIndex}` : "");
  return { subtitle: job.subtitle, elevenApiKey: env.ELEVEN_API, gptApiKey: env.GPT_API,
    subtitleSource: platform, subtitleIdentity: identity, subtitleBillingKey: jobHistory(job).key,
    subtitleAuthorization: await instagramSignature(env.BOT_TOKEN,
      `media-subtitle-${job.subtitle}-v1|${job.id}|${job.userId}|${platform}|${identity}|${jobHistory(job).key}`) };
}

async function mediaCacheContext(env: Env, job: YoutubeDownloadJob) {
  return {
    cacheUrl: `https://downloader.vexaagent.workers.dev/media-cache/${job.id}`,
    cacheToken: await instagramSignature(env.BOT_TOKEN, `cache:${job.id}`),
    ...(billingEnabled(env) ? { billing: true } : {}),
    mediaCacheKey: await mediaCacheKey(job),
    cacheHistoryKey: jobHistory(job).key, cacheSource: cacheSource(jobHistory(job).source),
    postCacheKey: await postCacheKey(env,job), cacheVisibility: job.publicInstagramCache ? "public" : "access",
  };
}

async function mediaCacheKey(job: YoutubeDownloadJob): Promise<string | undefined> {
  if (job.source === "pornhub") return `ph:${await cacheIdentity(job.url)}`;
  if (job.instagram?.kind === "music") {
    return job.instagram.musicVideoId ? `yt:${job.instagram.musicVideoId}:mp3` : undefined;
  }
  const target = job.instagram;
  const id = target?.shortcode || target?.mediaId;
  if (target && id && target.kind !== "live") return instagramFileCacheKey(id,target.videoIndex ?? 0,
    `${target.recognizeMusic ? "song-v2" : target.kind === "replay" ? "video" : target.kind}${job.subtitle ? `:sub-${job.subtitle}-v1` : ""}`,false,Boolean(target.mediaId));
  if (job.quality || job.audioMode) {
    const id = new URL(job.url).searchParams.get("v");
    if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) return `yt:${id}:${job.audioMode ? job.audioMode === "hq" ? "ah" : "al" : `v${job.quality}`}${job.subtitle ? `:sub-${job.subtitle}-v1` : ""}`;
  }
}

async function cacheIdentity(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))].map(b=>b.toString(16).padStart(2,"0")).join("");
}

async function postCacheKey(env: Env, job: YoutubeDownloadJob): Promise<string | undefined> {
  if (job.instagramPostRequest || job.publicInstagramCache && job.instagramPost && !job.instagramPost.storyId)
    return instagramPostCacheKey(job.instagramPostRequest?.shortcode || job.instagramPost!.shortcode,job.subtitle,job.subtitlePostIndex);
  if (job.social && job.social.platform !== "pinterest") return `ready:${job.social.platform}:${await cacheIdentity(JSON.stringify([job.social.url,Boolean(job.social.audioOnly),job.social.itemIndex ?? "all",job.subtitle || ""]))}`;
  if (job.reddit && !env.REDDIT_COOKIES?.trim()) return `ready:reddit:${await cacheIdentity(job.reddit.url)}`;
}

async function sendCachedPost(env: Env, job: YoutubeDownloadJob, statusId: number): Promise<ContainerResult | null> {
  if (billingEnabled(env) && job.subtitle) return null;
  // These paths still need their existing access/quality checks before file reuse.
  if (job.bandcamp || job.social?.platform === "pinterest" || job.instagram && !job.publicInstagramCache) return null;
  const key = await postCacheKey(env,job);
  if (!key) return null;
  const post = await telegramPostCache(env,"get",key);
  if (!post || billingEnabled(env) && post.files.some(file => !file.fileSize)) return null;
  let delivered = 0;
  for (const file of post.files) {
    const rows: SubtitleButton[][] = [];
    const shortcode = job.instagramPostRequest?.shortcode || job.instagramPost?.shortcode;
    if (file.method === "sendVideo" && shortcode) {
      rows.push([{text:"🎵 فقط صدا",callback_data:`iga|p|${shortcode}|${file.index}|${job.userId}`},
        {text:"🔎 پیداکردن آهنگ",callback_data:`igm|p|${shortcode}|${file.index}|${job.userId}`}]);
      const entry = await instagramSubtitleEntry(env,job.userId,job.chatId,"p",shortcode,file.index);
      if (entry.length) rows.push(entry);
    } else if (file.method === "sendVideo" && file.hasAudio && job.social) {
      const url = parseSocialUrl(String(file.data.caption || "").split("\n").at(-1) || "")?.url || job.social.url;
      const signature = (await instagramSignature(env.BOT_TOKEN,`social-audio:${job.chatId}:${job.userId}:${file.index}:${url}`)).slice(0,16);
      rows.push([{text:"🎵 فقط صدا",callback_data:`soa|${file.index}|${job.userId}|${signature}`}]);
    }
    const parameter = {sendVideo:"video",sendAudio:"audio",sendPhoto:"photo",sendDocument:"document",sendAnimation:"animation"}[file.method];
    try {
      const sent = await sendWithinAllowance(env, job.userId, file.fileSize,
        () => telegramCall(env.BOT_TOKEN,file.sourceMessage ? "copyMessage" : file.method,{...file.data,
        ...(file.sourceMessage ? {from_chat_id:file.sourceMessage.chatId,message_id:file.sourceMessage.messageId} : {[parameter]:file.fileId}),chat_id:job.chatId,
        reply_parameters:{message_id:job.requestMessageId,allow_sending_without_reply:true},
        ...(rows.length ? {reply_markup:{inline_keyboard:rows}} : {})},job.language), telegramMediaBytes, job.language, job.chatId);
      delivered++;
      await recordMediaDelivery(env,job.userId,job.chatId,sent,true,file.fileSize,
        file.method === "sendVideo" ? {source:cacheSource(jobHistory(job).source),downloadKey:jobHistory(job).key}:undefined);
      await recordSuccessfulDelivery(env,`${jobHistory(job).key}:${file.index}`);
    } catch (error) {
      if (/wrong.*file|file.*(?:invalid|expired)|file_reference|failed to get.*file/i.test(String(error)) ||
          file.sourceMessage && /message to copy not found|message can't be copied|message_id_invalid/i.test(String(error))) {
        await telegramPostCache(env,"delete",key);
        if (!delivered) return null;
      }
      const message = "⚠️ دریافت یا ارسال همهٔ فایل‌ها کامل نشد؛ فایل‌های دریافتی را بررسی کن و فقط موارد باقی‌مانده را دوباره درخواست بده.";
      await trackJob(env,job,delivered ? "partial":"failed",{delivered,detail:message});
      await safeTelegramCall(env.BOT_TOKEN,"editMessageText",{chat_id:job.chatId,message_id:statusId,text:message},job.language);
      return {ok:false,parts:delivered,message};
    }
  }
  await trackJob(env,job,"success",{delivered});
  await safeTelegramCall(env.BOT_TOKEN,"deleteMessage",{chat_id:job.chatId,message_id:statusId},job.language);
  return {ok:true,parts:delivered};
}

async function sendCachedMedia(env: Env, job: YoutubeDownloadJob, statusId?: number): Promise<boolean> {
  if (billingEnabled(env) && job.subtitle) return false;
  const key = await mediaCacheKey(job);
  if (!key) return false;
  const legacyKey = job.instagram && (job.instagram.shortcode || job.instagram.mediaId) && job.instagram.kind !== "live"
    ? `ig:${job.userId}:${job.instagram.shortcode || job.instagram.mediaId}:${job.instagram.videoIndex ?? 0}:${job.instagram.recognizeMusic ? "song-v2":job.instagram.kind}${job.subtitle ? `:sub-${job.subtitle}-v1`:""}` : undefined;
  let cached = await telegramFileCache(env, "get", key);
  const legacy = !cached && legacyKey;
  if (legacy) cached = await telegramFileCache(env,"get",legacy);
  if (!cached || !["sendAudio","sendVideo"].includes(cached.method) || billingEnabled(env) && !cached.fileSize) return false;
  try {
    const sent = await sendWithinAllowance(env, job.userId, cached.fileSize, async () => telegramCall(env.BOT_TOKEN, cached.method, {
      ...cached.data, [cached.method === "sendAudio" ? "audio" : "video"]: cached.fileId,
      chat_id: job.chatId, reply_parameters: { message_id: job.requestMessageId, allow_sending_without_reply: true },
      ...(cached.method === "sendVideo" && job.instagram?.kind === "replay" && (job.instagram.shortcode || job.instagram.mediaId) ? {
        reply_markup: { inline_keyboard: [await instagramSubtitleEntry(env, job.userId, job.chatId, job.instagram.mediaId ? "s" : "p",
          (job.instagram.mediaId || job.instagram.shortcode)!, job.instagram.videoIndex || 0)].filter(row=>row.length) },
      } : {}),
    }, job.language), telegramMediaBytes, job.language, job.chatId);
    await recordMediaDelivery(env, job.userId, job.chatId, sent, true, cached.fileSize, cached.method === "sendVideo" ? {source:cacheSource(jobHistory(job).source),downloadKey:jobHistory(job).key}:undefined);
    if (legacy) await telegramFileCache(env,"put",key,cached);
  } catch (error) {
    if (/wrong.*file|file.*(?:invalid|expired)|file_reference|failed to get.*file/i.test(error instanceof Error ? error.message : "")) {
      await telegramFileCache(env, "delete", key);
      if (legacy) await telegramFileCache(env,"delete",legacy);
      return false;
    }
    throw error; // An ambiguous send must never trigger a duplicate upload.
  }
  if (statusId) await safeTelegramCall(env.BOT_TOKEN, "deleteMessage", { chat_id: job.chatId, message_id: statusId }, job.language);
  return true;
}

function redactDiagnostic(detail: string, env: Env): string {
  const secrets = [env.BOT_TOKEN, env.API_HASH, env.INSTAGRAM_SESSIONID, env.ELEVEN_API, env.GPT_API]
    .filter((secret): secret is string => Boolean(secret)).sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    detail = detail.split(secret).join("[redacted]");
  }
  return detail.replace(/https?:\/\/[^\s"'<>]+/gi, "[url]")
    .replace(/\b(?:authorization|cookie|sessionid)\b["']?\s*[:=]\s*[^\r\n]+/gi, "[redacted]").slice(0, 2000);
}

function workflowFailureMessage(detail: string, phase: string): string {
  if (detail.includes("SUBTITLE_INVALID")) return "❌ درخواست زیرنویس معتبر نیست.";
  if (detail.includes("SUBTITLE_RUNTIME_NOT_READY")) return "❌ سرور زیرنویس هنوز نسخهٔ جدید را اجرا نمی‌کند؛ کمی بعد لینک را دوباره بفرست.";
  if (detail.includes("SUBTITLE_CONFIG")) return "❌ برای زیرنویس، ELEVEN_API و GPT_API را در Secretهای Worker تنظیم کن.";
  if (detail.includes("YT_CONFIG")) {
    return "❌ تنظیمات ارسال فایل آماده نیست؛ API_ID و API_HASH باید در Secretهای همین Worker تنظیم شوند.";
  }
  if (/DOWNLOAD_POOL_FULL|YT_HTTP_(503|429)|no container instance|max.*instance|provision/i.test(detail)) {
    return "❌ سرور دانلود هنوز آماده نیست یا ظرفیتش پر شده؛ کمی بعد دوباره لینک رو بفرست.";
  }
  if (phase === "startup" || /YT_HTTP_500|not listening|port.*ready/i.test(detail)) {
    return "❌ راه‌اندازی سرور دانلود ناموفق بود؛ وضعیت کانتینر باید بررسی شود.";
  }
  if (phase === "metadata") {
    return "❌ دریافت اطلاعات ویدیو از سرور دانلود کامل نشد؛ دوباره لینک رو بفرست.";
  }
  return "❌ ارتباط با سرور هنگام دانلود یا ارسال فایل قطع شد؛ دوباره لینک رو بفرست.";
}

async function containerResult<T>(env: Env, job: YoutubeDownloadJob, request: Request): Promise<T> {
  const container = pooledContainer(env, job);
  const response = await container.fetch(request);
  if (!response.ok) {
    const detail = redactDiagnostic(await response.text(), env);
    console.error("youtube container response failed", { jobId: job.id, status: response.status, detail });
    throw new Error(`YT_HTTP_${response.status}`);
  }
  try {
    return await response.json() as T;
  } catch {
    throw new Error("YT_INVALID_RESPONSE");
  }
}

function jobHistory(job: YoutubeDownloadJob): Omit<DownloadRecord, "status"> {
  if (job.instagramDm) return { key: job.id, userId: job.userId, source: "Instagram post", request: job.url || "Instagram Direct" };
  if (job.instagramPostRequest) return { key: `ig:${job.chatId}:${job.requestMessageId}:${job.userId}`,
    userId: job.userId, source: "Instagram post", request: job.url };
  if (job.instagramProfile?.target) return { key: `ig:${job.chatId}:${job.requestMessageId}:${job.userId}`,
    userId: job.userId, source: `Instagram ${job.instagramProfile.target.kind}`, request: job.url };
  if (job.instagramProfile) return { key: job.id, userId: job.userId, source: job.instagramProfile.kind === "story" ? "Instagram profile stories" : "Instagram profile posts", request: job.url };
  if (job.instagramProfileParent) return { key: job.id, userId: job.userId, source: job.instagramPost?.storyId ? "Instagram story" : "Instagram post", request: job.url };
  if (job.instagramPost) return { key: `ig:${job.chatId}:${job.requestMessageId}:${job.userId}`,
    userId: job.userId, source: "Instagram post", request: job.instagramPost.url };
  const ig = job.instagram;
  const source = job.reddit ? "Reddit" : job.bandcamp ? "Bandcamp" : job.social ? socialName(job.social.platform) : job.playlist ? "YouTube Playlist"
    : job.recognition ? "تشخیص آهنگ" : ig ? ig.kind === "music" ? "جست‌وجو و دانلود آهنگ" : `Instagram ${ig.kind}`
    : job.source === "pornhub" ? "Pornhub" : "YouTube";
  const request = job.url || job.reddit?.url || job.bandcamp?.url || job.social?.url || (job.playlist ? `${job.playlist.url} • ${job.playlist.start}-${job.playlist.end}` : "")
    || (job.recognition ? "فایل ارسالی برای تشخیص آهنگ" : ig?.musicVideoId ? `https://www.youtube.com/watch?v=${ig.musicVideoId}`
      : ig?.query || (ig?.shortcode ? `https://www.instagram.com/p/${ig.shortcode}/` : ig?.mediaId ? `Instagram Story ${ig.mediaId}`
        : ig?.username ? `Instagram @${ig.username}` : ig?.broadcastId ? `Instagram Live ${ig.broadcastId}` : source));
  return { key: ig || job.social || job.recognition || job.playlist || job.bandcamp || job.reddit ? job.id : `youtube:${job.chatId}:${job.requestMessageId}:${job.userId}`,
    userId: job.userId, source, request };
}

async function trackJob(env: Env, job: YoutubeDownloadJob, status: DownloadStatus, extra: Partial<DownloadRecord> = {}): Promise<void> {
  const history = jobHistory(job);
  await recordDownload(env, { ...history,
    ...((history.source === 'YouTube' && (job.quality || job.audioMode) || job.mediaSubtitleChosen) ? { subtitleLanguage: job.subtitle || null } : {}),
    ...(job.instagramProfile ? { excludeFromStats: true } : {}),
    ...(job.audioMode || job.playlist || job.recognition || job.bandcamp || job.social?.audioOnly || job.social?.platform === "soundcloud"
      || job.instagram?.kind === "audio" || job.instagram?.kind === "music" ? { category: "music" as const } : {}),
    ...extra, status });
}

export class YoutubeDownloadWorkflow extends WorkflowEntrypoint<Env, YoutubeDownloadJob> {
  private instagramEnvironment(job: YoutubeDownloadJob): Env & {
    INSTAGRAM_POST_PROVIDER?: "apify" | "brightdata"; INSTAGRAM_STORY_PROVIDER?: "apify" | "brightdata";
    recordBrightDataExtraction?: () => Promise<void>;
  } {
    const selection = job.instagramApi || (job.apifyAccount !== undefined
      ? { provider: "apify" as const, account: job.apifyAccount } : undefined);
    if (!selection) return this.env;
    const token = instagramApiToken(this.env, selection);
    return { ...this.env, INSTAGRAM_POST_PROVIDER: selection.provider, INSTAGRAM_STORY_PROVIDER: selection.provider,
      APIFY_API_TOKEN: selection.provider === "apify" ? token : undefined,
      BRIGHTDATA_API_KEY: selection.provider === "brightdata" ? token : undefined,
      recordBrightDataExtraction: selection.provider === "brightdata"
        ? () => recordBrightDataExtraction(this.env, selection.account, job.id) : undefined };
  }

  async run(event: WorkflowEvent<YoutubeDownloadJob>, step: WorkflowStep) {
    return withUserLanguage(this.env, event.payload.userId, () => this.runLocalized(event, step), event.payload.language);
  }

  private async runLocalized(event: WorkflowEvent<YoutubeDownloadJob>, step: WorkflowStep) {
    const { downloadWidget, ...payload } = event.payload;
    const job: YoutubeDownloadJob = { ...payload, language: isLanguage(payload.language) ? payload.language : currentLanguage() };
    const inspect = !job.instagramDm && !job.instagramProfile && !job.instagram && !job.instagramPost &&
      !job.instagramPostRequest && !job.reddit && !job.bandcamp && !job.recognition && !job.playlist && !job.social && !job.quality && !job.audioMode && job.source !== "pornhub";
    await step.do("track download request", () => trackJob(this.env, job, inspect ? "pending" : "processing"));
    if (billingEnabled(this.env)) {
      const allowed = await step.do("check download allowance", async () => {
        const account = await billingAction<BillingAccount>(this.env, job.userId, { op: "account" });
        const active = account.expires > Date.now();
        const issue = !active && job.source === "pornhub" ? "adult" : !active && job.subtitle ? "needPlan" :
          job.subtitle && !account.seconds ? "noTime" : !active && !account.bytes ? "quota" : undefined;
        if (!issue) return true;
        await billingNotice(this.env, job.userId, job.language!, issue, job.chatId);
        await trackJob(this.env, job, "failed");
        return false;
      });
      if (!allowed) return;
    }
    if (job.instagramDm) return this.runInstagramDm(job, step);
    if (job.instagramProfile) return this.runInstagramProfile(job, step);
    if (job.instagramPostRequest) return this.runInstagramPostRequest(job, step);
    if (job.reddit || job.bandcamp || job.instagram || job.instagramPost || job.recognition || job.playlist || job.social) {
      const result = await this.runInstagram(job, step).catch(error => {
        if (!job.instagramProfileParent) throw error;
        console.warn("instagram profile item interrupted", { jobId: job.id });
        return { ok: false } as ContainerResult;
      });
      if (job.instagramProfileParent) await step.do("notify instagram profile parent", async () => {
        const parent = await this.env.YOUTUBE_DOWNLOAD_WORKFLOW.get(job.instagramProfileParent!.id);
        await parent.sendEvent({ type: job.instagramProfileParent!.eventType,
          payload: { ok: result.ok && !result.partial,
            parts: result.parts || (result.ok ? job.instagramPost?.media.length || 1 : 0) } });
        return true;
      });
      return;
    }
    return this.runYoutube(job, step, downloadWidget);
  }

  private async notifyInstagramSessionFailure(job: YoutubeDownloadJob, step: WorkflowStep,
    providerCode: string, failure: ReturnType<typeof instagramSessionFailure>): Promise<void> {
    await step.do("notify admin Instagram session failure once", {
      retries: { limit: 0, delay: "1 second" }, timeout: "30 seconds",
    }, async () => {
      try {
        await withUserLanguage(this.env, ADMIN_USER_ID, () => telegramCall(this.env.BOT_TOKEN, "sendMessage", { chat_id: ADMIN_USER_ID,
          disable_notification: false, link_preview_options: { is_disabled: true },
          text: `⚠️ دانلود اینستاگرام با سشن حساب ناموفق بود\n\nلینک: https://www.instagram.com/p/${job.instagramPostRequest!.shortcode}/\nشناسه درخواست: ${job.id}\nسرویس اول: ${job.instagramApi?.provider || (job.apifyAccount !== undefined || this.env.APIFY_API_TOKEN?.trim() ? "apify" : "brightdata")}\nخطای سرویس: ${providerCode}\nخطای سشن: ${failure.code}\n${failure.status !== undefined ? `HTTP: ${failure.status}\n` : ""}${failure.endpoint ? `مسیر: ${failure.endpoint}\n` : ""}${failure.upstreamCode ? `پاسخ اینستاگرام: ${failure.upstreamCode}\n` : ""}\n${failure.message}` }));
      } catch { console.warn("instagram session admin notification failed", { jobId: job.id }); }
      return true;
    });
  }

  // Resolve public posts inside the durable Workflow. The Telegram webhook
  // already returned, so Apify can finish without depending on that socket.
  // A no-retry paid step and a stable Workflow ID prevent double billing when
  // Telegram re-delivers an update or the Worker is restarted.

  private async runInstagramPostRequest(job: YoutubeDownloadJob, step: WorkflowStep): Promise<void> {
    let sessionUsed = false;
    let providerCode = "INSTAGRAM_NO_MEDIA";
    try {
      const providerEnv = this.instagramEnvironment(job);
      // Creating the Telegram status in a checkpointed step prevents duplicate
      // progress messages if Telegram retries the same incoming webhook.
      const statusId = await step.do("show public Instagram post status once", {
        retries: { limit: 0, delay: "1 second" }, timeout: "30 seconds",
      }, async () => {
        const status = await telegramCall<TelegramMessage>(this.env.BOT_TOKEN, "sendMessage", {
          chat_id: job.chatId,
          text: "⏳ لینک اینستاگرام رو گرفتم، دارم فایل رو آماده می‌کنم…",
          reply_parameters: { message_id: job.requestMessageId, allow_sending_without_reply: true },
        }, job.language);
        return status.message_id;
      });
      job.statusMessageId = statusId;
      if (job.sharedCacheVersion === 1 && await step.do("reuse complete public Instagram post", {retries:{limit:0,delay:"1 second"},timeout:"5 minutes"},
        () => sendCachedPost(this.env,job,statusId))) return;
      const primary = await step.do("resolve public Instagram post once", {
        // A TopAPI run can take nearly five minutes. Never retry a paid extraction.
        retries: { limit: 0, delay: "1 second" }, timeout: "8 minutes",
      }, async () => {
        try { return { media: await resolveInstagramPostForWorkflow(job.url, job.instagramPostRequest!.shortcode, providerEnv) }; }
        catch (error) {
          const detail = error instanceof Error ? error.message : "";
          return { error: /^(?:TOPAPI|BRIGHTDATA|INSTAGRAM)_[A-Z0-9_]+$/.test(detail) ? detail : "INSTAGRAM_PROVIDER_FAILED" };
        }
      });
      let media = primary.media;
      if (!media?.length) {
        sessionUsed = true;
        providerCode = primary.error || providerCode;
        // One personal-account attempt after the chosen provider fails. Neither
        // the paid provider nor a rejected session is retried automatically.
        const fallback = await step.do("resolve Instagram post with saved session once", {
          retries: { limit: 0, delay: "1 second" }, timeout: "2 minutes",
        }, async () => {
          try {
            const post = await resolveInstagramSessionPost(job.instagramPostRequest!.shortcode, this.env);
            return { media: await instagramProfilePostMedia(post, this.env) };
          } catch (error) { return { failure: instagramSessionFailure(error) }; }
        });
        media = fallback.media;
        if (fallback.failure || !media?.length) {
          const failure = fallback.failure || instagramSessionFailure(new Error("INSTAGRAM_NO_MEDIA"));
          console.warn("instagram session fallback failed", { jobId: job.id, providerCode: primary.error,
            code: failure.code, status: failure.status, endpoint: failure.endpoint, upstreamCode: failure.upstreamCode });
          await this.notifyInstagramSessionFailure(job, step, primary.error || "INSTAGRAM_NO_MEDIA", failure);
          await step.do("track Instagram session fallback failure", () => trackJob(this.env, job, "failed", { detail: failure.code }));
          await step.do("report Instagram session fallback failure", { retries: { limit: 0, delay: "1 second" } }, () =>
            safeTelegramCall(this.env.BOT_TOKEN, "editMessageText", { chat_id: job.chatId, message_id: statusId, text: failure.message }, job.language));
          return;
        }
      }
      if (!media?.length) throw new Error("INSTAGRAM_NO_MEDIA");
      job.publicInstagramCache = !sessionUsed;
      if (job.subtitle && job.subtitlePostIndex !== undefined) {
        const item = media[job.subtitlePostIndex];
        if (!item || item.kind !== "video") throw new Error("SUBTITLE_INVALID");
        media = [item];
      }

      if (job.subtitle || media.some(item => item.kind === "video" && (item.size === null || item.size > 19_000_000))) {
        // The same complete-file uploader is used only when Telegram's direct
        // video URL limit cannot accommodate the resolved media.
        const upload: InstagramPostUpload = {
          shortcode: job.instagramPostRequest!.shortcode, url: job.url,
          chatId: job.chatId, userId: job.userId,
          requestMessageId: job.requestMessageId,
          statusMessageId: job.statusMessageId!, media,
        };
        const result = await this.runInstagram({ ...job, instagramPost: upload, instagramPostRequest: undefined }, step);
        if (sessionUsed && !result.ok) await this.notifyInstagramSessionFailure(job, step, providerCode,
          { code: "session_media_delivery_failed", message: "فایل با سشن پیدا شد، اما دانلود/ارسال کامل نشد؛ این خطا به‌تنهایی به معنی قفل حساب نیست." });
        return;
      }

      const delivered = await step.do("deliver public Instagram post once", {
        retries: { limit: 0, delay: "1 second" }, timeout: "5 minutes",
      }, () => sendInstagramPostDirect(
        this.env, { kind: "post", url: job.url, shortcode: job.instagramPostRequest!.shortcode },
        { chat: { id: job.chatId }, message_id: job.requestMessageId, from: { id: job.userId } },
        media, `ig:${job.chatId}:${job.requestMessageId}:${job.userId}`, !sessionUsed,
      ));
      await step.do("record public Instagram post delivery", () =>
        trackJob(this.env, job, "success", { delivered }));
      if (job.statusMessageId) await step.do("clear public Instagram post status", {
        retries: { limit: 0, delay: "1 second" }, timeout: "30 seconds",
      }, () => safeTelegramCall(this.env.BOT_TOKEN, "deleteMessage", {
        chat_id: job.chatId, message_id: job.statusMessageId,
      }, job.language));
    } catch (error) {
      const cause = error instanceof Error ? error.message : "UNKNOWN";
      if (sessionUsed) await this.notifyInstagramSessionFailure(job, step, providerCode,
        { code: "session_media_delivery_failed", message: "مسیر دانلود با سشن کامل نشد؛ خطا ممکن است مربوط به دریافت یا ارسال فایل باشد و قفل حساب را ثابت نمی‌کند." });
      console.warn("instagram post workflow failed", {
        code: /^TOPAPI_[A-Z0-9_]+$/.test(cause) || /^BRIGHTDATA_[A-Z0-9_]+$/.test(cause)
          ? cause : "INSTAGRAM_RESOLUTION_OR_DELIVERY_ERROR",
        provider: job.instagramApi?.provider || (job.apifyAccount !== undefined || this.env.APIFY_API_TOKEN?.trim() ? "apify" : "brightdata"),
        account: job.instagramApi?.account ?? job.apifyAccount ?? 1,
        jobId: job.id,
      });
      // Never restart a paid provider call after an ambiguous timeout.
      await step.do("track public Instagram post failure", { retries: { limit: 0, delay: "1 second" } }, () =>
        trackJob(this.env, job, "failed", { detail: "دریافت یا ارسال پست اینستاگرام کامل نشد." }));
      await step.do("report public Instagram post failure", { retries: { limit: 0, delay: "1 second" } }, () =>
        safeTelegramCall(this.env.BOT_TOKEN, job.statusMessageId ? "editMessageText" : "sendMessage", {
          chat_id: job.chatId, ...(job.statusMessageId ? { message_id: job.statusMessageId } : {}),
          text: instagramPostFriendlyError(error),
        }, job.language));
    }
  }

  private async resolvePublicStory(job: YoutubeDownloadJob, target: StoryTarget, step: WorkflowStep) {
    const providerEnv = this.instagramEnvironment(job);
    if (providerEnv.INSTAGRAM_STORY_PROVIDER === "brightdata") throw new Error("❌ Bright Data برای استوری/هایلایت پشتیبانی نمی‌شود.");
    if (!providerEnv.APIFY_API_TOKEN?.trim()) throw new Error("apify_auth");
    const token = await instagramSignature(this.env.BOT_TOKEN, `apify-story:${job.id}`);
    // Checkpoint the run ID immediately, independently of waiting and reading.
    // An ambiguous start is never automatically re-POSTed.
    const started = await step.do("start public Instagram story once", {
      retries: { limit: 0, delay: "1 second" }, timeout: "40 seconds",
    }, async () => {
      try { return { run: await startInstagramStoryRun(target, providerEnv, {
        url: `https://downloader.vexaagent.workers.dev/instagram/apify-events/${job.id}`, token,
      }) }; }
      catch (error) { return { error: instagramVideoErrorText(error) }; }
    });
    if (!started.run) throw new Error(started.error);
    const run = started.run;
    if (!["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(run.status)) {
      try {
        const event = await step.waitForEvent<{ runId: string; status: string }>("await public Instagram story", {
          type: `apify-story-${run.id}`, timeout: "12 minutes",
        });
        if (event.payload.runId !== run.id) throw new Error("Unexpected Apify story run");
      } catch (error) {
        if (error instanceof Error && error.message === "Aborting engine: Grace period complete") throw error;
        // Recover a completed run if its callback was lost. One read of the
        // known run is safe; it never creates a replacement extraction.
        console.warn("instagram apify story completion unavailable", { jobId: job.id, runId: run.id });
      }
    }
    const result = await step.do("read completed public Instagram story", {
      retries: { limit: 2, delay: "3 seconds", backoff: "exponential" }, timeout: "2 minutes",
    }, async () => {
      try { return { media: await readInstagramStoryRun(run.id, target, providerEnv) }; }
      catch (error) {
        // Retry only transient reads of this run, never its paid start.
        if (error instanceof Error && ["apify_pending", "apify_timeout", "apify_server_error"].includes(error.message)) throw error;
        return { error: instagramVideoErrorText(error) };
      }
    });
    if (!result.media) throw new Error(result.error);
    return result.media;
  }

  private async runInstagramProfile(job: YoutubeDownloadJob, step: WorkflowStep): Promise<void> {
    let statusId: number | undefined;
    const stories = job.instagramProfile!.kind === "story";
    const providerEnv = this.instagramEnvironment(job);
    const target = job.instagramProfile!.target;
    const label = target?.kind === "highlight" ? "هایلایت" : stories ? "استوری" : "پست";
    let delivered = 0;
    let count = 0;
    let after: string | null = null;
    const seen = new Set<string>();
    const cursors = new Set<string>();
    try {
      statusId = await step.do("show instagram profile status", async () => {
        const status = await telegramCall<TelegramMessage>(this.env.BOT_TOKEN, "sendMessage", {
          chat_id: job.chatId, text: target ? `⏳ دارم ${label} را آماده می‌کنم…` : `⏳ دارم ${label}‌های @${job.instagramProfile!.username} را دریافت می‌کنم…`,
          reply_parameters: { message_id: job.requestMessageId, allow_sending_without_reply: true },
        }, job.language);
        return status.message_id;
      });
      const publicMedia = stories && (job.instagramApi !== undefined || job.apifyAccount !== undefined || providerEnv.APIFY_API_TOKEN?.trim())
        ? await this.resolvePublicStory(job, target || { kind: "story", username: job.instagramProfile!.username,
          storyId: null, url: job.url }, step) : undefined;
      for (let pageNumber = 0; ; pageNumber++) {
        // Persist precise failures as well as pages: replay must not re-probe a
        // rejected account or create another batch of already delivered posts.
        const page = await step.do(`read instagram profile page ${pageNumber}`, { retries: { limit: 0, delay: "1 second" }, timeout: "5 minutes" }, async () => {
          try {
            if (target && publicMedia) return { value: { posts: publicMedia.map(item => ({
              shortcode: item.storyId!, storyId: item.storyId,
              url: target.url, groups: [item.variants || [item]],
            })), next: null } };
            return { value: stories
            ? { posts: await instagramProfileStories(job.instagramProfile!.username, { ...providerEnv,
                resolvePublicStory: async () => publicMedia!,
              }), next: null }
            : await instagramProfilePage(job.instagramProfile!.username, after, this.env) }; }
          catch (error) { return { error: stories ? instagramVideoErrorText(error) : instagramProfileErrorText(error) }; }
        });
        if (!page.value) throw new Error(page.error);
        // Keep small Story files on the existing URL sender. Only large or
        // unknown-size videos require the complete-file Container uploader.
        if (target) {
          const media = await step.do("prepare public Instagram story files", {
            retries: { limit: 0, delay: "1 second" }, timeout: "2 minutes",
          }, async () => {
            const items = [];
            for (const post of page.value!.posts) items.push(...await instagramProfilePostMedia(post, this.env));
            return items;
          });
          if (!job.subtitle && !media.some(item => item.kind === "video" && (item.size === null || item.size > 19_000_000))) {
            const sent = await step.do("deliver public Instagram story once", {
              retries: { limit: 0, delay: "1 second" }, timeout: "5 minutes",
            }, async () => (await sendResolvedStory(this.env, target, { update_id: 0, message: {
              message_id: job.requestMessageId, chat: { id: job.chatId }, from: { id: job.userId },
            } }, media, statusId)).json() as Promise<{ ok: boolean; delivered: number }>);
            await step.do("record public Instagram story delivery", () => trackJob(this.env, job,
              sent.ok ? "success" : sent.delivered ? "partial" : "failed", { delivered: sent.delivered }));
            return;
          }
        }
        for (const post of page.value.posts) {
          if (seen.has(post.shortcode)) continue;
          seen.add(post.shortcode);
          const sequence = ++count;
          const eventType = `profile-post-${sequence}`;
          const childId = `${job.id}-profile-${sequence}`;
          const prepared = await step.do(`prepare instagram profile post ${sequence}`, { retries: { limit: 0, delay: "1 second" }, timeout: "8 minutes" }, async () => {
            try { return { media: !stories && job.instagramApi
              ? await resolveInstagramPostForWorkflow(post.url, post.shortcode, { ...providerEnv,
                  recordBrightDataExtraction: job.instagramApi.provider === "brightdata"
                    ? () => recordBrightDataExtraction(this.env, job.instagramApi!.account, `${job.id}:profile:${post.shortcode}`) : undefined,
                })
              : await instagramProfilePostMedia(post, this.env) }; }
            catch (error) { return { error: !stories && job.instagramApi
              ? instagramPostFriendlyError(error) : instagramProfileErrorText(error) }; }
          });
          if (!prepared.media) throw new Error(prepared.error);
          const childStatus = await step.do(`show instagram profile post ${sequence}`, async () => {
            const status = await telegramCall<TelegramMessage>(this.env.BOT_TOKEN, "sendMessage", {
              chat_id: job.chatId, text: `⬇️ در حال دریافت ${label} ${sequence} از @${job.instagramProfile!.username}…`,
            }, job.language);
            return status.message_id;
          });
          await step.do(`start instagram profile post ${sequence}`, async () => {
            const child: YoutubeDownloadJob = { id: childId, chatId: job.chatId, userId: job.userId,
              requestMessageId: job.requestMessageId, url: post.url, subtitle: job.subtitle, mediaSubtitleChosen: job.mediaSubtitleChosen,
              instagramProfileParent: { id: job.id, eventType },
              instagramPost: { shortcode: post.shortcode, ...(post.storyId ? { storyId: post.storyId } : {}), url: post.url, chatId: job.chatId,
                userId: job.userId, requestMessageId: job.requestMessageId, statusMessageId: childStatus, media: prepared.media! } };
            try { await this.env.YOUTUBE_DOWNLOAD_WORKFLOW.create({ id: childId, params: { ...child, language: isLanguage(job.language) ? job.language : currentLanguage() } }); }
            catch (error) {
              if (!/already|exists|duplicate|conflict/i.test(error instanceof Error ? error.message : String(error))) throw error;
            }
            return true;
          });
          const result = await step.waitForEvent<{ ok: boolean; parts: number }>(`await instagram profile post ${sequence}`,
            { type: eventType, timeout: "24 hours" });
          delivered += result.payload.parts;
          if (!result.payload.ok) throw new Error(`❌ دریافت یا ارسال ${label} کامل نشد؛ برای جلوگیری از تکرار فایل، ادامه متوقف شد.`);
          await step.do(`track instagram profile progress ${sequence}`, () => trackJob(this.env, job, "processing", { delivered }));
        }
        if (!page.value.next) break;
        if (cursors.has(page.value.next)) throw new Error("❌ ادامهٔ فهرست پست‌ها تکراری بود؛ دریافت متوقف شد.");
        cursors.add(page.value.next);
        after = page.value.next;
      }
      await step.do("complete instagram profile", async () => {
        await trackJob(this.env, job, "success", { delivered });
        await telegramCall(this.env.BOT_TOKEN, "editMessageText", { chat_id: job.chatId, message_id: statusId,
          text: count ? `✅ دریافت ${count} ${label} از @${job.instagramProfile!.username} تمام شد؛ ${delivered} فایل ارسال شد.`
            : `این حساب ${label} قابل دسترسی برای نشست متصل ندارد.` }, job.language);
        return true;
      });
    } catch (error) {
      if (error instanceof Error && error.message === "Aborting engine: Grace period complete") throw error;
      const text = error instanceof Error && error.message.startsWith("❌") ? error.message
        : stories && (job.instagramApi !== undefined || job.apifyAccount !== undefined || providerEnv.APIFY_API_TOKEN?.trim()) ? instagramVideoErrorText(error)
        : `❌ دریافت ${label}‌های حساب کامل نشد؛ دسترسی حساب و وضعیت ارسال را بررسی کن.`;
      await step.do("fail instagram profile", async () => {
        await trackJob(this.env, job, delivered ? "partial" : "failed", { delivered, detail: text });
        await safeTelegramCall(this.env.BOT_TOKEN, statusId ? "editMessageText" : "sendMessage", {
          chat_id: job.chatId, message_id: statusId,
          text: `${text}${delivered ? `\n${delivered} فایل پیش از توقف ارسال شد.` : ""}`,
        }, job.language);
        return true;
      });
    }
  }

  private async runYoutube(job: YoutubeDownloadJob, step: WorkflowStep, widget?: YoutubeDownloadJob["downloadWidget"]): Promise<void> {
    const source = job.source === "pornhub" ? "pornhub" : "youtube";
    let statusMessageId = job.statusMessageId;
    let widgetMessageId: number | null = null;
    let widgetOutcome: "sent" | "failed" | undefined;
    const widgetDetails = widget && job.quality ? { quality: job.quality, language: job.language ?? currentLanguage() } : undefined;
    let phase = "startup";
    let lease: PoolLease | undefined;
    const startContainer = async (suffix = "") => {
      const assignment = await step.do(`reserve download capacity${suffix}`, { retries: { limit: 0, delay: "1 second" } }, () => downloadPool(this.env).acquire(job.id));
      if (!assignment) throw new Error("DOWNLOAD_POOL_FULL");
      lease = assignment;
      job.containerIndex = assignment.instance;
      return step.do(
        `start youtube container${suffix}`,
        {
          retries: { limit: 2, delay: "5 seconds", backoff: "linear" },
          timeout: "2 minutes",
        },
        async () => {
          await pooledContainer(this.env, job).startShared(job.containerIndex!);
          return true;
        },
      );
    };

    try {
      // Optional post-processing is authorized before cache access or downloads.
      if (job.subtitle && (!isSubtitleLanguage(job.subtitle) || !job.quality || job.audioMode || job.source))
        throw new Error("SUBTITLE_INVALID");
      if (job.subtitle && (!this.env.ELEVEN_API?.trim() || !this.env.GPT_API?.trim()))
        throw new Error("SUBTITLE_CONFIG");
      if (!job.quality && !job.audioMode && job.source !== "pornhub") {
        statusMessageId = await step.do(
          "show youtube quality status",
          {
            retries: { limit: 3, delay: "2 seconds", backoff: "linear" },
            timeout: "1 minute",
          },
          async () => {
            const status = await telegramCall<TelegramMessage>(this.env.BOT_TOKEN, "sendMessage", {
              chat_id: job.chatId,
              text: "🔎 دارم کیفیت‌های موجود این ویدیو رو بررسی می‌کنم…",
              reply_parameters: { message_id: job.requestMessageId, allow_sending_without_reply: true },
            }, job.language);
            return status.message_id;
          },
        );

        // Catalog reuse precedes Container admission; selected-file delivery is unchanged.
        const videoId = new URL(job.url).searchParams.get("v") || "";
        const catalogKey = `yt:${videoId}:${await instagramSignature(this.env.BOT_TOKEN, `catalog-v1:${this.env.YOUTUBE_COOKIES || ''}`)}`;
        const cachedCatalog = await step.do("read youtube quality catalog", () => youtubeCatalogCache(this.env, "get", catalogKey));
        if (!cachedCatalog) await startContainer();
        phase = "metadata";
        const metadata: YoutubeMetadataResult = await step.do(
          "inspect youtube qualities",
          {
            retries: { limit: 1, delay: "1 second", backoff: "constant" },
            timeout: "6 minutes",
          },
          async () => {
            if (cachedCatalog) return cachedCatalog;
            const result = await containerResult<YoutubeMetadataResult>(this.env, job,
              new Request("http://container/metadata", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ url: job.url, userId: job.userId }),
              }),
            );
            await youtubeCatalogCache(this.env, "put", catalogKey, result);
            return result;
          },
        );

        if (!metadata.ok || !metadata.videoId) {
          await step.do("track metadata failure", () => trackJob(this.env, job, "failed", { detail: metadata.message || "دریافت اطلاعات ویدیو ناموفق بود." }));
          await step.do("show youtube metadata error", async () => {
            await safeTelegramCall(this.env.BOT_TOKEN, "editMessageText", {
              chat_id: job.chatId,
              message_id: statusMessageId,
              text: metadata.message || "❌ کیفیت‌های این ویدیو دریافت نشد. دوباره لینک رو بفرست.",
            }, job.language);
            return true;
          });
          return;
        }

        const qualities = normalizeQualities(metadata.qualities);
        if (qualities.length === 0 && !metadata.audioAvailable) {
          await step.do("track unavailable qualities", () => trackJob(this.env, job, "failed", { title: metadata.title, detail: "کیفیت قابل دانلود پیدا نشد." }));
          await step.do("show no youtube qualities", async () => {
            await safeTelegramCall(this.env.BOT_TOKEN, "editMessageText", {
              chat_id: job.chatId,
              message_id: statusMessageId,
              text: "❌ کیفیت قابل دانلود برای این ویدیو پیدا نشد.",
            }, job.language);
            return true;
          });
          return;
        }

        await step.do("track quality selection", () => trackJob(this.env, job, "awaiting_selection", { title: metadata.title }));
        await step.do("show youtube quality buttons", async () => {
          const menu = await subtitleMenuRequest(this.env, {
            op: "open", userId: job.userId, chatId: job.chatId, messageId: statusMessageId!,
            menu: { videoId: metadata.videoId!, requestMessageId: job.requestMessageId, userId: job.userId,
              chatId: job.chatId, messageId: statusMessageId!, title: metadata.title,
              qualities, audioAvailable: Boolean(metadata.audioAvailable), sizes: metadata.sizes,
              preference: { enabled: false }, createdAt: Date.now() },
          });
          await telegramCall(this.env.BOT_TOKEN, "editMessageText", {
            chat_id: job.chatId,
            message_id: statusMessageId,
            text: `${formatVideoTitle(metadata.title)}\n\nکیفیت یا حالت دانلود رو انتخاب کن:`,
            reply_markup: {
              inline_keyboard: [...await buildCachedQualityKeyboard(this.env,menu), ...subtitleButtons(menu)],
            },
          }, job.language);
          return true;
        });
        return;
      }

      const selectionText = formatSelection(job);
      if (!statusMessageId) {
        statusMessageId = await step.do(
          "show youtube download status",
          {
            retries: { limit: 3, delay: "2 seconds", backoff: "linear" },
            timeout: "1 minute",
          },
          async () => {
            const status = await telegramCall<TelegramMessage>(this.env.BOT_TOKEN, "sendMessage", {
              chat_id: job.chatId,
              text: job.source === "pornhub" ? "⬇️ دارم ویدیوی Pornhub را دانلود می‌کنم…" : `⏳ ${selectionText} انتخاب شد؛ دانلود شروع شد…`,
              reply_parameters: { message_id: job.requestMessageId, allow_sending_without_reply: true },
            }, job.language);
            return status.message_id;
          },
        );
      }

      if (!/^\d+$/.test(this.env.API_ID || "") || !this.env.API_HASH?.trim()) {
        throw new Error("YT_CONFIG");
      }
      // The sample only observes the result. The existing status ID still goes to the downloader.
      if (widgetDetails) {
        widgetMessageId = await step.do("show video download widget", { retries: { limit: 0, delay: "1 second" } }, () =>
          sendVideoDownloadWidget(this.env.BOT_TOKEN, job.chatId, widget?.threadId,
            { ...widgetDetails, state: "preparing" }));
      }
      if (await step.do("reuse telegram youtube file", { retries: { limit: 0, delay: "1 second" }, timeout: "1 minute" }, () => sendCachedMedia(this.env, job, statusMessageId))) {
        widgetOutcome = "sent";
        await step.do("record cached youtube delivery", async () => {
          await recordSuccessfulDelivery(this.env, `youtube:${job.id}`);
          await trackJob(this.env, job, "success", { delivered: 1, detail: formatSelection(job) });
        });
        return;
      }
      await startContainer();
      phase = "transfer";
      let result: ContainerResult;
      let wait = 0;
      while (true) {
        const suffix = wait ? ` after telegram wait ${wait}` : "";
        result = await step.do(
          `${job.audioMode ? "download and send youtube audio" : "download and send youtube video"}${suffix}`,
          {
            retries: { limit: 0, delay: "1 second", backoff: "constant" },
            timeout: "30 minutes",
          },
          async () => {
            if (job.subtitle || billingEnabled(this.env)) {
              const capability = await containerResult<{ subtitleVersion?: number; billingVersion?: number }>(this.env, job,
                new Request("http://container/health"));
              if (job.subtitle && (capability.subtitleVersion || 0) < (job.subtitle === "fa" ? 1 : 2)) throw new Error("SUBTITLE_RUNTIME_NOT_READY");
              if (billingEnabled(this.env) && capability.billingVersion !== 1) throw new Error("BILLING_RUNTIME_NOT_READY");
            }
            return containerResult<ContainerResult>(this.env, job,
              new Request("http://container/download", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ ...job, language: isLanguage(job.language) ? job.language : await userLanguage(this.env, job.userId), statusMessageId, botToken: this.env.BOT_TOKEN,
                  ...await mediaCacheContext(this.env, job),
                  ...(job.subtitle ? {
                    elevenApiKey: this.env.ELEVEN_API, gptApiKey: this.env.GPT_API,
                    subtitleAuthorization: await instagramSignature(this.env.BOT_TOKEN,
                      `subtitle-${job.subtitle}-v1|${job.id}|${job.userId}|${new URL(job.url).searchParams.get("v")}|${job.quality}`),
                  } : {}),
                }),
              }),
            );
          },
        );
        if (result.ok || job.subtitle || !result.retrySafe || result.phase !== "upload" || result.rpcCode !== 420
            || !["FLOOD_WAIT", "SLOWMODE_WAIT"].includes(result.errorCode || "")
            || !Number.isSafeInteger(result.retryAfterSeconds) || result.retryAfterSeconds! < 0) break;
        wait++;
        const waitSuffix = ` for telegram wait ${wait}`;
        console.info("youtube delivery waiting for telegram", { jobId: job.id, rpcMethod: result.rpcMethod,
          retryAfterSeconds: result.retryAfterSeconds });
        await step.do(`track telegram wait${waitSuffix}`, () => trackJob(this.env, job, "processing", { detail: result.message }));
        // A definitive rejection is safe to resume. Release the host while the
        // Workflow timer waits; never replay an ambiguous HTTP/send failure.
        await step.do(`release download capacity${waitSuffix}`, { retries: { limit: 3, delay: "1 second" }, timeout: "1 minute" },
          () => downloadPool(this.env).release(job.id, lease!.token));
        lease = undefined;
        phase = "telegram_wait";
        await step.sleep(`wait for telegram ${wait}`, `${Math.max(1, result.retryAfterSeconds!)} seconds`);
        phase = "startup";
        await startContainer(` after telegram wait ${wait}`);
        phase = "transfer";
      }

      widgetOutcome = result.ok ? "sent" : "failed";
      if (result.ok) {
        await step.do("record youtube delivery", async () => {
          await recordSuccessfulDelivery(this.env, `youtube:${job.id}`);
          await trackJob(this.env, job, "success", { delivered: 1, title: result.title, detail: formatSelection(job) });
          return true;
        });
      } else {
        console.error(`${source} download rejected`, { source, jobId: job.id, phase: result.phase || "transfer",
          code: result.errorCode || "SOURCE_REJECTED",
          type: result.errorType, rpcMethod: result.rpcMethod, rpcCode: result.rpcCode, retryAfterSeconds: result.retryAfterSeconds,
          detail: redactDiagnostic(result.diagnostic || result.message || "download failed", this.env) });
        await step.do("track youtube rejection", () => trackJob(this.env, job, "failed", { title: result.title, detail: result.message || "دریافت یا ارسال فایل ناموفق بود." }));
      }
    } catch (error) {
      widgetOutcome ??= "failed";
      const detail = redactDiagnostic(error instanceof Error ? error.message : String(error), this.env);
      console.error(`${source} workflow failed`, { source, jobId: job.id, phase, detail });
      const failureMessage = workflowFailureMessage(detail, phase);
      await step.do("track youtube failure", () => trackJob(this.env, job, "failed", { detail: failureMessage }));

      await step.do(
        "notify youtube workflow failure",
        {
          retries: { limit: 3, delay: "3 seconds", backoff: "linear" },
          timeout: "1 minute",
        },
        async () => {
          if (statusMessageId) {
            await safeTelegramCall(this.env.BOT_TOKEN, "editMessageText", {
              chat_id: job.chatId,
              message_id: statusMessageId,
              text: failureMessage, _errorDetail: detail,
            }, job.language);
          } else {
            await safeTelegramCall(this.env.BOT_TOKEN, "sendMessage", {
              chat_id: job.chatId,
              text: failureMessage, _errorDetail: detail,
              reply_parameters: { message_id: job.requestMessageId, allow_sending_without_reply: true },
            }, job.language);
          }
          return true;
        },
      );
    } finally {
      if (lease) await step.do("release download capacity", { retries: { limit: 3, delay: "1 second" }, timeout: "1 minute" }, () => downloadPool(this.env).release(job.id, lease!.token));
      if (widgetMessageId && widgetDetails && widgetOutcome) {
        const messageId = widgetMessageId;
        const state = widgetOutcome;
        await step.do("finish video download widget", { retries: { limit: 0, delay: "1 second" } }, async () => {
          await updateVideoDownloadWidget(this.env.BOT_TOKEN, job.chatId, messageId, { ...widgetDetails, state });
          return true;
        });
      }
    }
  }

  private async runInstagramDm(job: YoutubeDownloadJob, step: WorkflowStep): Promise<void> {
    const dm = job.instagramDm!;
    const allowed = await step.do("check Instagram Direct download access", { retries: { limit: 0, delay: "1 second" } }, async () => {
      const prompt = await instagramDmDeliveryGate(this.env, job.userId, dm);
      if (!prompt) return true;
      await safeTelegramCall(this.env.BOT_TOKEN, "sendMessage", { chat_id: job.chatId, ...prompt }, job.language);
      return false;
    });
    if (!allowed) {
      await step.do("record Instagram Direct access denial", () => trackJob(this.env, job, "failed"));
      return;
    }
    const shortcode = dm.permalink ? new URL(dm.permalink).pathname.split("/")[2] : job.id.split("-")[2].slice(0, 20);
    const status = await step.do("show Instagram Direct status", { retries: { limit: 0, delay: "1 second" } }, () =>
      telegramCall<TelegramMessage>(this.env.BOT_TOKEN, "sendMessage", { chat_id: job.chatId,
        text: "⬇️ دارم فایل دایرکت اینستاگرام را آماده می‌کنم…" }, job.language));
    try {
      type DirectMedia = InstagramPostUpload["media"];
      const primary = await step.do<DirectMedia | { media: DirectMedia; providerError: string }>(
        "resolve Instagram Direct attachments", { retries: { limit: 0, delay: "1 second" }, timeout: "8 minutes" }, async () => {
          const attached = await resolveInstagramDm(this.env, dm).catch(() => []);
          if (!dm.permalink || attached.length > 1 || attached[0]?.kind === "video") return attached;
          const instagramApi = (await instagramApiSettings(this.env)).posts;
          try {
            return await resolveInstagramPostForWorkflow(dm.permalink, shortcode, this.instagramEnvironment({ ...job, instagramApi }));
          } catch (error) {
            const detail = error instanceof Error ? error.message : "";
            const providerError = /^(?:TOPAPI|BRIGHTDATA|INSTAGRAM)_[A-Z0-9_]+$/.test(detail) ? detail : "INSTAGRAM_PROVIDER_FAILED";
            return { media: attached, providerError };
          }
        });
      let media = Array.isArray(primary) ? primary : primary.media;
      if (!Array.isArray(primary)) {
        const fallback = await step.do("resolve Instagram Direct with saved session once",
          { retries: { limit: 0, delay: "1 second" }, timeout: "2 minutes" }, async () => {
            try {
              const post = await resolveInstagramSessionPost(shortcode, this.env, { publicOnly: true });
              return await instagramProfilePostMedia(post, this.env);
            } catch (error) {
              const failure = instagramSessionFailure(error);
              console.warn("instagram direct session fallback failed", { providerCode: primary.providerError,
                code: failure.code, status: failure.status });
              return [];
            }
          });
        if (fallback.length) media = fallback;
      }
      if (!media.length) throw new Error("IG_DM_NO_MEDIA");
      const direct = media.length === 1 && media[0].size !== null &&
        media[0].size <= (media[0].kind === "photo" ? 4_800_000 : 19_000_000);
      if (direct) {
        const sent = await step.do("send Instagram Direct file", { retries: { limit: 0, delay: "1 second" }, timeout: "1 minute" }, async () => {
          try {
            return await sendInstagramPostDirect(this.env, { kind: "post", url: job.url, shortcode },
              { chat: { id: job.chatId }, message_id: job.requestMessageId, from: { id: job.userId } }, media, job.id, false, true);
          } catch (error) {
            if (error instanceof Error && /failed to get HTTP URL content|wrong type of the web page content|file is too big|wrong file identifier/i.test(error.message)) return 0;
            throw error;
          }
        });
        if (sent) {
          await step.do("record Instagram Direct delivery", async () => {
            await trackJob(this.env, job, "success", { delivered: sent });
            await safeTelegramCall(this.env.BOT_TOKEN, "deleteMessage", { chat_id: job.chatId, message_id: status.message_id }, job.language);
          });
          return;
        }
      }
      await this.runInstagram({ ...job, instagramPost: { shortcode, url: job.url, chatId: job.chatId, userId: job.userId,
        requestMessageId: job.requestMessageId, statusMessageId: status.message_id, media } }, step);
    } catch (error) {
      if (error instanceof Error && error.message === "Aborting engine: Grace period complete") throw error;
      await step.do("record Instagram Direct failure", { retries: { limit: 0, delay: "1 second" } }, async () => {
        await trackJob(this.env, job, "failed", { detail: "دریافت یا ارسال فایل دایرکت کامل نشد." });
        await safeTelegramCall(this.env.BOT_TOKEN, "editMessageText", { chat_id: job.chatId, message_id: status.message_id,
          text: "❌ دریافت یا ارسال فایل دایرکت کامل نشد. اگر فایل به تلگرام نرسیده، پست را دوباره در دایرکت بفرست." }, job.language);
      });
    }
  }

  private async runInstagram(job: YoutubeDownloadJob, step: WorkflowStep): Promise<ContainerResult> {
    let statusId: number | undefined;
    let started = false;
    let lease: PoolLease | undefined;
    let phase = "status";
    let engineInterrupted = false;
    try {
      statusId = await step.do("show instagram video status", async () => {
        if (job.instagramPost) return job.instagramPost.statusMessageId;
        const message = await telegramCall<TelegramMessage>(this.env.BOT_TOKEN, "sendMessage", {
          chat_id: job.chatId, reply_parameters: { message_id: job.requestMessageId, allow_sending_without_reply: true },
          text: job.reddit ? "⬇️ دارم فایل‌های Reddit را آماده می‌کنم…" : job.bandcamp ? "🎵 دارم آهنگ‌های Bandcamp را آماده می‌کنم…" : job.social ? `⬇️ دارم ${job.social.audioOnly ? "صدای ویدیوی" : "فایل"} ${socialName(job.social.platform)} را دریافت می‌کنم…` : job.playlist ? `🎵 دارم آهنگ‌های ${job.playlist.start}-${job.playlist.end} پلی‌لیست را به‌صورت MP3 آماده می‌کنم…` : job.recognition || job.instagram?.recognizeMusic ? "🎧 دارم آهنگ داخل فایل را شناسایی می‌کنم…" : job.instagram?.kind === "music" ? "🔎 دارم آهنگ را پیدا می‌کنم…" : job.instagram?.kind === "audio" ? "🎵 دارم صدای ویدیوی اینستاگرام را آماده می‌کنم…" : "🔎 دارم لایو یا بازپخش اینستاگرام را بررسی می‌کنم…",
        }, job.language);
        return message.message_id;
      });
      // Private Instagram media must still be visible to the connected account.
      // Public song-query cache hits can be delivered without source resolution.
      const needsAccessCheck = Boolean(job.instagram && job.instagram.kind !== "music");
      const cachedPost = job.sharedCacheVersion === 1 ? await step.do("reuse complete public media post", {retries:{limit:0,delay:"1 second"},timeout:"5 minutes"},
        () => sendCachedPost(this.env,job,statusId!)) : null;
      if (cachedPost) return cachedPost;
      if (!needsAccessCheck && await step.do("reuse telegram media file", { retries: { limit: 0, delay: "1 second" }, timeout: "1 minute" }, () => sendCachedMedia(this.env, job, statusId))) {
        await step.do("record cached media delivery", async () => {
          await recordSuccessfulDelivery(this.env, `instagram:${job.id}`);
          await trackJob(this.env, job, "success", { delivered: 1 });
        });
        return { ok: true, parts: 1 };
      }
      // Return friendly failures durably, without retrying rejected Instagram sessions.
      phase = "resolution";
      const resolution = await step.do("resolve instagram live or replay", { retries: { limit: 0, delay: "1 second" }, timeout: "2 minutes" }, async () => {
        try {
          const source: MediaSource = job.instagramPost ? { mode: "replay", title: "Instagram",
            instagramPost: { shortcode: job.instagramPost.shortcode, ...(job.instagramDm ? { privateDm: true } : {}), ...(job.instagramPost.storyId ? { storyId: job.instagramPost.storyId } : {}), media: job.instagramPost.media, ...(job.subtitlePostIndex !== undefined ? { subtitleIndex: job.subtitlePostIndex } : {}) } }
            : job.reddit ? { mode: "replay", title: "Reddit", reddit: job.reddit }
            : job.bandcamp ? { mode: "replay", title: "Bandcamp", audioOnly: true, bandcamp: job.bandcamp }
            : job.social ? { mode: "replay", title: socialName(job.social.platform), social: job.social } : job.playlist ? { mode: "replay", title: "YouTube Playlist", audioOnly: true, playlist: job.playlist } : job.recognition
            ? { mode: "replay", title: "Music recognition", audioOnly: true, recognition: job.recognition }
            : await resolveInstagramVideo(job.instagram!, this.env);
          return { source };
        }
        catch (error) { return { message: instagramVideoErrorText(error) }; }
      });
      if (!resolution.source) {
        await step.do("track source failure", () => trackJob(this.env, job, "failed", { detail: resolution.message }));
        await step.do("show instagram resolution error", () => telegramCall<boolean>(this.env.BOT_TOKEN, "editMessageText", {
          chat_id: job.chatId, message_id: statusId, text: resolution.message,
        }, job.language));
        return { ok: false };
      }
      const source = resolution.source;
      if (needsAccessCheck && await step.do("reuse accessible instagram file", { retries: { limit: 0, delay: "1 second" }, timeout: "1 minute" }, () => sendCachedMedia(this.env, job, statusId))) {
        await step.do("record cached media delivery", async () => {
          await recordSuccessfulDelivery(this.env, `instagram:${job.id}`);
          await trackJob(this.env, job, "success", { delivered: 1 });
        });
        return { ok: true, parts: 1 };
      }
      phase = "startup";
      if (!/^\d+$/.test(this.env.API_ID || "") || !this.env.API_HASH?.trim()) throw new Error("YT_CONFIG");
      const assignment = await step.do("reserve download capacity", { retries: { limit: 0, delay: "1 second" } }, () => downloadPool(this.env).acquire(job.id));
      if (!assignment) throw new Error("DOWNLOAD_POOL_FULL");
      lease = assignment;
      job.containerIndex = assignment.instance;
      await step.do("start instagram container", { retries: { limit: 2, delay: "5 seconds", backoff: "linear" }, timeout: "2 minutes" }, async () => {
        await pooledContainer(this.env, job).startShared(job.containerIndex!);
        return true;
      });
      started = true;
      phase = "capture";
      await step.do("begin instagram capture", { retries: { limit: 2, delay: "3 seconds" }, timeout: "1 minute" }, async () => {
        if (job.subtitle || billingEnabled(this.env)) {
          const capability = await containerResult<{ subtitleVersion?: number; billingVersion?: number }>(this.env, job, new Request("http://container/health"));
          if (job.subtitle && (capability.subtitleVersion || 0) < 4) throw new Error("SUBTITLE_RUNTIME_NOT_READY");
          if (billingEnabled(this.env) && capability.billingVersion !== 1) throw new Error("BILLING_RUNTIME_NOT_READY");
        }
        const signature = (await instagramSignature(this.env.BOT_TOKEN, `stop:${job.chatId}:${job.requestMessageId}:${job.userId}`)).slice(0, 16);
        const result = await pooledContainer(this.env, job).instagramRequest("start", {
          id: job.id, source, language: isLanguage(job.language) ? job.language : await userLanguage(this.env, job.userId), botToken: this.env.BOT_TOKEN, chatId: job.chatId, requestMessageId: job.requestMessageId, userId: job.userId,
          statusMessageId: statusId,
          stopData: `igs|${job.requestMessageId}|${job.userId}|${signature}`,
          completionUrl: `https://downloader.vexaagent.workers.dev/instagram/events/${job.id}`,
          completionToken: await instagramSignature(this.env.BOT_TOKEN, `event:${job.id}`),
          ...await mediaCacheContext(this.env, job),
          ...(job.instagram?.shortcode || job.instagram?.mediaId ? { subtitleOrigin: { kind: job.instagram.mediaId ? "s" : "p",
            id: job.instagram.mediaId || job.instagram.shortcode, index: job.instagram.videoIndex || 0 } } : {}),
          ...await mediaSubtitleContext(this.env, job),
        });
        if (!result.ok) throw new Error("IG_START_FAILED");
        return true;
      });
      // A completion event may arrive before this call; Workflows buffers it.
      phase = "wait";
      let ready = await step.waitForEvent<ContainerResult>("await instagram recording", { type: "instagram-ready", timeout: "150 minutes" });
      if (job.bandcamp && ready.payload.ok && ready.payload.bandcampOptions) {
        phase = "quality";
        const options = bandcampOptions(ready.payload.bandcampOptions);
        if (!options) throw new Error("BANDCAMP_SELECTION_INVALID");
        await step.do("show bandcamp audio qualities", { retries: { limit: 0, delay: "1 second" } }, async () => {
          const expires = Math.floor(Date.now() / 1000) + 8 * 60;
          const rows = await Promise.all(options.map(async (option, index) => {
            const value = `bandcamp:${job.chatId}:${job.requestMessageId}:${job.userId}:${index}:${expires}`;
            const signature = (await instagramSignature(this.env.BOT_TOKEN, value)).slice(0, 16);
            return [{ text: option.label, callback_data: `bcq|${job.requestMessageId}|${job.userId}|${index}|${expires}|${signature}` }];
          }));
          await telegramCall(this.env.BOT_TOKEN, "editMessageText", { chat_id: job.chatId, message_id: statusId,
            text: "🎵 کیفیت صدای Bandcamp را انتخاب کن:\nفقط فرمت‌های قابل‌دریافت نمایش داده می‌شوند. انتخاب تا ۸ دقیقه فعال است.",
            reply_markup: { inline_keyboard: rows } }, job.language);
        });
        const selection = await step.waitForEvent<{ index: number }>("await bandcamp quality", { type: "bandcamp-quality", timeout: "8 minutes" });
        const index = selection.payload.index;
        if (!Number.isInteger(index) || !options[index]) throw new Error("BANDCAMP_SELECTION_INVALID");
        await step.do("apply bandcamp quality", { retries: { limit: 2, delay: "2 seconds" }, timeout: "1 minute" }, async () => {
          const result = await pooledContainer(this.env, job).instagramRequest("start", { id: job.id, bandcampFormatId: options[index].id });
          if (!result.ok) throw new Error("BANDCAMP_SELECTION_EXPIRED");
          return true;
        });
        phase = "wait";
        ready = await step.waitForEvent<ContainerResult>("await bandcamp audio preparation", { type: "bandcamp-prepared", timeout: "30 minutes" });
      }
      if (!ready.payload.ok) {
        await step.do("track capture failure", () => trackJob(this.env, job, "failed", { title: source.title, detail: ready.payload.message || "دریافت محتوا کامل نشد." }));
        await step.do("show instagram capture failure", () => telegramCall<boolean>(this.env.BOT_TOKEN, "editMessageText", {
          chat_id: job.chatId, message_id: statusId, text: ready.payload.message || "❌ دریافت لایو کامل نشد؛ دوباره لینک را بفرست.", reply_markup: { inline_keyboard: [] },
        }, job.language));
        return { ok: false };
      }
      phase = "upload";
      let result: ContainerResult;
      let telegramWait = 0;
      while (true) {
        const suffix = telegramWait ? ` after telegram wait ${telegramWait}` : "";
        result = await step.do(`send complete instagram recording${suffix}`, { retries: { limit: 0, delay: "1 second" }, timeout: "30 minutes" }, () =>
          pooledContainer(this.env, job).instagramRequest("send", { id: job.id }),
        );
        if (result.ok || !result.retrySafe || result.phase !== "upload" || result.rpcCode !== 420
            || !["FLOOD_WAIT", "SLOWMODE_WAIT"].includes(result.errorCode || "")
            || !Number.isSafeInteger(result.retryAfterSeconds) || result.retryAfterSeconds! < 0) break;
        telegramWait++;
        console.info("instagram delivery waiting for telegram", { jobId: job.id, rpcMethod: result.rpcMethod,
          retryAfterSeconds: result.retryAfterSeconds });
        await step.do(`track instagram telegram wait ${telegramWait}`, () =>
          trackJob(this.env, job, "processing", { detail: result.message }));
        // Unlike YouTube, the prepared Instagram file lives in this assigned Container.
        // Keep its lease and job while the Workflow sleeps; never replay an ambiguous send.
        phase = "telegram_wait";
        await step.sleep(`wait for instagram telegram ${telegramWait}`, `${Math.max(1, result.retryAfterSeconds!)} seconds`);
        phase = "upload";
      }
      if (result.ok) {
        const searchOnly = job.instagram?.kind === "music" && !job.instagram.musicVideoId;
        await step.do("track media result", () => trackJob(this.env, job, searchOnly ? "results" : result.partial ? "partial" : "success", {
          title: result.title || source.title, delivered: searchOnly ? 0 : Math.min(20, result.parts || 1),
          detail: result.partial ? result.message : undefined,
        }));
        // Search results are messages, not downloaded files.
        if (!(job.instagram?.kind === "music" && !job.instagram.musicVideoId)) await step.do("record instagram video delivery", async () => {
          for (let i = 0; i < Math.min(20, result.parts || 1); i++) await recordSuccessfulDelivery(this.env, `instagram:${job.id}${i ? `:${i}` : ""}`);
        });
      } else if ((job.reddit || job.bandcamp || job.social || job.instagramPost) && result.message) {
        await step.do("track partial media result", () => trackJob(this.env, job, result.parts ? "partial" : "failed", {
          title: result.title || source.title, delivered: result.parts || 0, detail: result.message,
        }));
        if (result.parts) await step.do("record partial social delivery", async () => {
          for (let i = 0; i < Math.min(20, result.parts || 0); i++) await recordSuccessfulDelivery(this.env, `instagram:${job.id}${i ? `:${i}` : ""}`);
        });
        await step.do("show social delivery failure", () => telegramCall<boolean>(this.env.BOT_TOKEN, "editMessageText", {
          chat_id: job.chatId, message_id: statusId, text: result.message,
        }, job.language));
      } else throw new Error(`IG_SEND_FAILED ${redactDiagnostic([result.errorCode, result.diagnostic, result.message].filter(Boolean).join(": "), this.env)}`);
      return result;
    } catch (error) {
      // Workflows interrupts the current invocation during platform lifecycle
      // changes. This is not a capture failure: the persisted event wait can
      // resume on a later invocation. Do not notify users or tear down the
      // Container/lease while its completion event is still outstanding.
      if (error instanceof Error && error.message === "Aborting engine: Grace period complete") {
        engineInterrupted = true;
        throw error;
      }
      console.error("instagram video workflow failed", { jobId: job.id, phase,
        type: error instanceof Error ? error.name : "error",
        detail: redactDiagnostic(error instanceof Error ? error.message : String(error), this.env) });
      await step.do("track media failure", () => trackJob(this.env, job, "failed", {
        detail: "دریافت یا ارسال کامل نشد؛ تحویل فایل تأیید نشده است.",
      }));
      await step.do("notify instagram video failure", async () => {
        const text = error instanceof Error && /YT_CONFIG|DOWNLOAD_POOL_FULL|max.*instance|provision/i.test(error.message)
          ? workflowFailureMessage(error.message, "startup")
          : job.bandcamp ? phase === "quality" ? "❌ انتخاب کیفیت منقضی یا نامعتبر است؛ لینک Bandcamp را دوباره بفرست."
            : "❌ دریافت یا آماده‌سازی فایل صوتی Bandcamp کامل نشد؛ دوباره لینک را بفرست."
          : job.reddit ? "❌ دریافت یا ارسال Reddit کامل نشد؛ پیش از درخواست دوباره، فایل‌های دریافتی چت را بررسی کن."
          : job.instagramPost ? "❌ دریافت یا ارسال پست اینستاگرام کامل نشد؛ اگر فایلی دریافت کرده‌ای، پیش از درخواست دوباره بررسی کن."
          : job.social ? `❌ دریافت یا ارسال فایل ${socialName(job.social.platform)} کامل نشد؛ اگر فایلی دریافت کرده‌ای، پیش از درخواست دوباره بررسی کن.` : job.recognition || job.playlist || job.instagram?.kind === "music" || job.instagram?.kind === "audio" ? "❌ دریافت یا ارسال فایل صوتی کامل نشد؛ درخواست را دوباره بفرست." : "❌ ضبط یا ارسال لایو کامل نشد؛ لینک را دوباره بفرست. ممکن است سرور ری‌استارت شده باشد.";
        await safeTelegramCall(this.env.BOT_TOKEN, statusId ? "editMessageText" : "sendMessage", {
          chat_id: job.chatId, message_id: statusId, text, _errorDetail: redactDiagnostic(String(error), this.env), reply_markup: { inline_keyboard: [] },
        }, job.language);
        return true;
      });
      return { ok: false };
    } finally {
      if (!engineInterrupted) {
        try {
          if (started) await step.do("release instagram recording", { retries: { limit: 1, delay: "2 seconds" }, timeout: "1 minute" }, async () => {
            const container = pooledContainer(this.env, job);
            try { await container.instagramRequest("cleanup", { id: job.id }); }
            finally { await container.releaseInstagram(job.id); }
            return true;
          });
        } finally {
          if (lease) await step.do("release download capacity", { retries: { limit: 3, delay: "1 second" }, timeout: "1 minute" }, () => downloadPool(this.env).release(job.id, lease!.token));
        }
      }
    }
  }
}

async function telegramCall<T = unknown>(
  token: string,
  method: string,
  payload: Record<string, unknown>,
  language?: Language,
): Promise<T> {
  // Workflow step callbacks do not inherit the outer AsyncLocalStorage scope.
  // Re-enter it only for this existing message transport, using the saved language.
  if (isLanguage(language)) return withUserLanguage({}, undefined, () => telegramCall<T>(token, method, payload), language);
  await telegramTextMotion(token, method, payload);
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(telegramCustomEmoji(method, payload)),
  });
  const data = (await response.json()) as TelegramApiResponse<T>;
  if (!response.ok || !data.ok) {
    throw new Error(data.description || `Telegram ${method} failed`);
  }
  return data.result as T;
}

async function safeTelegramCall(
  token: string,
  method: string,
  payload: Record<string, unknown>,
  language?: Language,
): Promise<void> {
  try {
    await telegramCall(token, method, payload, language);
  } catch (error) {
    console.warn("youtube telegram call failed", {
      method,
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}

function isYoutubeQuality(value: number): value is YoutubeQuality {
  return SUPPORTED_QUALITIES.includes(value as YoutubeQuality);
}

function normalizeQualities(values: number[] | undefined): YoutubeQuality[] {
  if (!Array.isArray(values)) return [];
  return SUPPORTED_QUALITIES.filter((quality) => values.includes(quality));
}

function formatVideoTitle(title: string | undefined): string {
  const clean = (title || "YouTube video").replace(/\s+/g, " ").trim();
  const truncated = clean.length > 120 ? `${clean.slice(0, 117)}…` : clean;
  return `🎬 ${truncated}`;
}

function qualityLabel(quality: YoutubeQuality): string {
  if (quality === 360) return "360p Low";
  if (quality === 480) return "480p Standard";
  if (quality === 720) return "⭐ 720p HD";
  return "1080p Full HD";
}

function formatSelection(job: Pick<YoutubeDownloadJob, "quality" | "audioMode" | "subtitle">): string {
  if (job.audioMode === "low") return "🎵 Audio Low";
  if (job.audioMode === "hq") return "🎧 Audio HQ";
  return qualityLabel(job.quality!) + (job.subtitle ? ` • زیرنویس ${subtitleName(job.subtitle)}` : "");
}

function fileSizeLabel(size: YoutubeFileSize | undefined): string {
  if (!size || !Number.isFinite(size.bytes) || size.bytes <= 0) return "Size unknown";
  const bytes = size.bytes;
  const label = bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(2)} GB`
    : bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1000))} KB`;
  return label;
}

async function buildCachedQualityKeyboard(env: Env, menu: SubtitleMenu): Promise<SubtitleButton[][]> {
  const rows: SubtitleButton[][] = buildQualityKeyboard(normalizeQualities(menu.qualities),menu.audioAvailable,menu.videoId,menu.requestMessageId,menu.userId,menu.sizes);
  if (menu.preference.enabled && !menu.preference.language) return rows;
  const suffix = menu.preference.enabled ? `:sub-${menu.preference.language}-v1` : "";
  await Promise.all(rows.flat().map(async button=>{
    const quality=/^ytq\|[^|]+\|(360|480|720|1080)\|/.exec(button.callback_data || "")?.[1];
    if (!quality) return;
    const cached=await telegramFileCache(env,"get",`yt:${menu.videoId}:v${quality}${suffix}`);
    if (cached?.method === "sendVideo") button.icon_custom_emoji_id="5372917041193828849";
  }));
  return rows;
}

function buildQualityKeyboard(
  qualities: YoutubeQuality[],
  audioAvailable: boolean,
  videoId: string,
  requestMessageId: number,
  userId: number,
  sizes?: Record<string, YoutubeFileSize>,
): Array<Array<{ text: string; callback_data: string }>> {
  const buttons = qualities.map((quality) => ({
    text: `${qualityLabel(quality)} ${fileSizeLabel(sizes?.[String(quality)])}`,
    callback_data: `ytq|${videoId}|${quality}|${requestMessageId}|${userId}`,
  }));
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let index = 0; index < buttons.length; index += 2) {
    rows.push(buttons.slice(index, index + 2));
  }
  if (audioAvailable) {
    rows.push([
      {
        text: `🎵 Audio Low ${fileSizeLabel(sizes?.low)}`,
        callback_data: `ytq|${videoId}|al|${requestMessageId}|${userId}`,
      },
      {
        text: `🎧 Audio HQ ${fileSizeLabel(sizes?.hq)}`,
        callback_data: `ytq|${videoId}|ah|${requestMessageId}|${userId}`,
      },
    ]);
  }
  return rows;
}

function parseQualityCallback(data: string | undefined): ParsedQualityCallback | null {
  if (!data) return null;
  const match = /^ytq\|([A-Za-z0-9_-]{6,20})\|(360|480|720|1080|al|ah)\|(\d+)\|(\d+)$/.exec(data);
  if (!match) return null;

  const requestMessageId = Number(match[3]);
  const userId = Number(match[4]);
  if (
    !Number.isSafeInteger(requestMessageId) ||
    requestMessageId <= 0 ||
    !Number.isSafeInteger(userId) ||
    userId <= 0
  ) {
    return null;
  }

  const choice = match[2];
  if (choice === "al" || choice === "ah") {
    return {
      videoId: match[1],
      audioMode: choice === "al" ? "low" : "hq",
      requestMessageId,
      userId,
    };
  }

  const quality = Number(choice);
  if (!isYoutubeQuality(quality)) return null;
  return {
    videoId: match[1],
    quality,
    requestMessageId,
    userId,
  };
}

function socialName(platform: SocialInput["platform"]): string {
  return { x: "X", pinterest: "Pinterest", tiktok: "TikTok", soundcloud: "SoundCloud", aparat: "Aparat" }[platform];
}

// Only individual posts/tracks, never profiles, boards, feeds or arbitrary URLs.
function parseSocialUrl(text: string): SocialInput | null {
  const command = /^\/([a-z]+)(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.exec(text);
  if (command && !["x", "twitter", "pinterest", "tiktok", "soundcloud", "aparat", "audio"].includes(command[1].toLowerCase())) return null;
  const audio = command?.[1].toLowerCase() === "audio" ? { audioOnly: true as const } : {};
  for (const raw of text.match(/https?:\/\/[^\s<>"']+/gi) || []) {
    try {
      const u = new URL(raw.replace(/[),.!?\]}،؛]+$/g, ""));
      if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || u.port) continue;
      const host = u.hostname.toLowerCase();
      const path = u.pathname;
      let m: RegExpExecArray | null;
      if (["aparat.com", "www.aparat.com"].includes(host)
          && (m = /^\/(?:v\/|video\/video\/embed\/videohash\/)([A-Za-z0-9]{1,32})(?:\/[^?#]*)?$/.exec(path))) {
        return { platform: "aparat", url: `https://www.aparat.com/v/${m[1]}`, ...audio };
      }
      if (["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com", "m.twitter.com"].includes(host)
          && (m = /^\/(?:[A-Za-z0-9_]+\/status|i\/web\/status|statuses)\/(\d{1,25})(?:\/video\/([1-9]\d?))?\/?$/.exec(path))) {
        return { platform: "x", url: `https://x.com/i/status/${m[1]}${m[2] ? `/video/${m[2]}` : ""}`, ...audio };
      }
      if (/^(?:(?:www|[a-z]{2})\.)?pinterest\.(?:com|fr|de|ch|jp|cl|ca|it|co\.uk|nz|ru|com\.au|at|pt|co\.kr|es|com\.mx|dk|ph|th|com\.uy|co|nl|info|kr|ie|vn|com\.vn|ec|mx|in|pe|co\.at|hu|co\.in|co\.nz|id|com\.ec|com\.py|tw|be|uk|com\.bo|com\.pe)$/.test(host)
          && (m = /^\/pin\/(?:[\w-]+--)?(\d{1,25})(?:\/sent)?\/?$/.exec(path))) {
        return { platform: "pinterest", url: `https://www.pinterest.com/pin/${m[1]}/`, ...audio };
      }
      if (["pin.it", "vm.tiktok.com", "vt.tiktok.com", "on.soundcloud.com"].includes(host) && /^\/[A-Za-z0-9_-]{3,128}\/?$/.test(path)) {
        return { platform: host === "pin.it" ? "pinterest" : host === "on.soundcloud.com" ? "soundcloud" : "tiktok", url: `https://${host}${path}`, ...audio };
      }
      if (["tiktok.com", "www.tiktok.com", "m.tiktok.com"].includes(host)) {
        if ((m = /^\/@([\w.-]+)\/(video|photo)\/(\d{1,25})\/?$/.exec(path))) return { platform: "tiktok", url: `https://www.tiktok.com/@${m[1]}/${m[2]}/${m[3]}`, ...audio };
        if (/^\/t\/[A-Za-z0-9_-]{3,128}\/?$/.test(path)) return { platform: "tiktok", url: `https://www.tiktok.com${path}`, ...audio };
      }
      if (["soundcloud.com", "www.soundcloud.com", "m.soundcloud.com"].includes(host) && /^\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/?$/.test(path)
          && !/^\/(?:discover|search|you|stations|charts|stream|upload)\//i.test(path)
          && !/\/(?:sets|tracks|albums|likes|reposts|popular-tracks|spotlight|comments)\/?$/i.test(path)) {
        return { platform: "soundcloud", url: `https://soundcloud.com${path.replace(/\/$/, "")}`, ...audio };
      }
    } catch { /* Keep scanning message URLs. */ }
  }
  return null;
}

function extractYouTubeUrl(text: string): string | null {
  const matches = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];

  for (const raw of matches) {
    const candidate = raw.replace(/[),.!?\]}،؛]+$/g, "");
    try {
      const url = new URL(candidate);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) continue;
      const host = url.hostname.toLowerCase();
      if (!["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be",
            "youtube-nocookie.com", "www.youtube-nocookie.com"].includes(host)) continue;
      const id = host.endsWith("youtu.be") ? /^\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1]
        : url.pathname === "/watch" ? url.searchParams.get("v")
        : /^\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1];
      if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) return `https://www.youtube.com/watch?v=${id}`;
    } catch {
      // Keep scanning URLs in the message.
    }
  }

  return null;
}

function extractPornhubUrl(text: string): string | null {
  for (const raw of text.match(/https?:\/\/[^\s<>"']+/gi) ?? []) {
    try {
      const url = new URL(raw.replace(/[),.!?\]}]+$/g, ""));
      if (url.username || url.password || url.port || !/(^|\.)pornhub\.(com|org|net)$/i.test(url.hostname)) continue;
      const id = url.pathname === "/view_video.php" ? url.searchParams.get("viewkey") : /^\/embed\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1];
      if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
      return `https://${url.hostname.toLowerCase()}/view_video.php?viewkey=${id}`;
    } catch { /* Keep scanning URLs in the message. */ }
  }
  return null;
}

function parsePlaylist(text: string): PlaylistInput | null {
  const explicit = /^\/playlist(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text);
  const args = explicit ? text.replace(/^\/playlist(?:@[A-Za-z0-9_]+)?\s*/i, "").trim().split(/\s+/)
    : [(text.match(/https?:\/\/[^\s<>"']+/i)?.[0] || text).replace(/[),.!?\]}،؛]+$/g, "")];
  if (args.length > 2) return null;
  try {
    const url = new URL(args[0]);
    if (url.protocol !== "https:" || url.username || url.password || url.port
        || !["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"].includes(url.hostname)) return null;
    if (!explicit && url.pathname !== "/playlist") return null;
    const id = url.searchParams.get("list");
    if (!id || !/^[A-Za-z0-9_-]{6,150}$/.test(id)) return null;
    const range = args[1] ? /^(\d+)-(\d+)$/.exec(args[1]) : null;
    if (args[1] && !range) return null;
    const start = range ? Number(range[1]) : 1, end = range ? Number(range[2]) : 20;
    if (!Number.isSafeInteger(start) || start < 1 || end < start || end - start >= 20 || end > 10000) return null;
    return { url: `https://www.youtube.com/playlist?list=${id}`, start, end };
  } catch { return null; }
}

function isStartCommand(text: string): boolean {
  return /^\/start(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text.trim());
}

function trackedUser(message: TelegramMessage): TrackedUser | null {
  const id = message.from?.id ?? (message.chat.id > 0 ? message.chat.id : 0);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return {
    id,
    username: message.from?.username,
    firstName: message.from?.first_name,
    lastName: message.from?.last_name,
  };
}

async function createYoutubeInspectWorkflow(
  env: Env,
  update: TelegramUpdate,
  url: string,
  source?: "pornhub",
): Promise<Response> {
  const message = update.message!;
  const user = trackedUser(message);
  const userId = user?.id ?? message.chat.id;
  const job: YoutubeDownloadJob = {
    id: source === "pornhub" ? `ytdl-${message.chat.id}-${message.message_id}-${userId}` : `ytq-${update.update_id}`,
    chatId: message.chat.id,
    requestMessageId: message.message_id,
    userId,
    url,
    ...(source ? { source } : {}),
  };

  await trackJob(env, job, "pending");
  try {
    await env.YOUTUBE_DOWNLOAD_WORKFLOW.create({ id: job.id, params: { ...job, language: isLanguage(job.language) ? job.language : currentLanguage() } });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (!/already|exists|duplicate|conflict/i.test(detail)) {
      await trackJob(env, job, "failed", { detail: "ایجاد درخواست دانلود ناموفق بود." });
      console.error("youtube inspect workflow create failed", { jobId: job.id, detail });
      await safeTelegramCall(env.BOT_TOKEN, "sendMessage", {
        chat_id: message.chat.id,
        _errorDetail: redactDiagnostic(detail, env),
        text: source === "pornhub" ? "❌ شروع دانلود Pornhub ناموفق بود؛ دوباره لینک را بفرست." : "❌ نتونستم کیفیت‌های YouTube رو بررسی کنم. دوباره لینک رو بفرست.",
        reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
      });
    }
  }

  return Response.json({ ok: true });
}

async function subtitleMenuRequest(env: Env, body: Record<string, unknown>): Promise<SubtitleMenu> {
  const response = await env.ADMIN_STATS.getByName("global").fetch("https://admin-stats/youtube-subtitles", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(response.status === 409 ? "SUBTITLE_MENU_CONSUMED" : response.status === 410 ? "SUBTITLE_MENU_EXPIRED"
    : response.status === 412 ? "SUBTITLE_MENU_CHANGED" : response.status === 423 ? "SUBTITLE_LOCKED" : "SUBTITLE_SETTINGS_UNAVAILABLE");
  return response.json() as Promise<SubtitleMenu>;
}

async function editSubtitleMenu(env: Env, menu: SubtitleMenu, picker = false): Promise<void> {
  picker = picker && !menu.locked;
  const keyboard: SubtitleButton[][] = picker ? [...(menu.mediaSource ? menu.baseButtons || [] : []), ...subtitleButtons(menu, true)] : menu.mediaSource ? [
    ...(menu.baseButtons || []),
    ...(menu.preference.enabled && !menu.locked ? [[{ text: "دریافت با زیرنویس", callback_data: `msd|${menu.videoId}|${menu.requestMessageId}|${menu.userId}` }]] : []),
    ...subtitleButtons(menu),
  ] : [
    ...await buildCachedQualityKeyboard(env,menu), ...subtitleButtons(menu),
  ];
  if (menu.mediaSource) {
    await telegramCall(env.BOT_TOKEN, "editMessageReplyMarkup", { chat_id: menu.chatId, message_id: menu.messageId,
      reply_markup: { inline_keyboard: keyboard } }).catch(error => {
        if (!(error instanceof Error && /message is not modified/i.test(error.message))) throw error;
      });
    return;
  }
  try {
    await telegramCall(env.BOT_TOKEN, "editMessageText", { chat_id: menu.chatId, message_id: menu.messageId,
      text: picker ? `${formatVideoTitle(menu.title)}\n\nزبان زیرنویس را انتخاب کن:`
        : `${formatVideoTitle(menu.title)}\n\nکیفیت یا حالت دانلود رو انتخاب کن:`,
      reply_markup: { inline_keyboard: keyboard } });
  } catch (error) {
    if (!(error instanceof Error && /message is not modified/i.test(error.message))) throw error;
  }
}

function subtitleMenuError(error: unknown): string {
  const code = error instanceof Error ? error.message : "";
  return code === "SUBTITLE_MENU_CONSUMED" ? "دانلود این درخواست قبلاً شروع شده؛ دوباره لینک را بفرست."
    : code === "SUBTITLE_LOCKED" ? SUBTITLE_LOCK_NOTICE
    : code === "SUBTITLE_MENU_EXPIRED" ? "این منو منقضی شده؛ دوباره لینک را بفرست."
    : code === "SUBTITLE_MENU_CHANGED" ? "تنظیمات تغییر کرده؛ دوباره کیفیت را انتخاب کن."
    : "تنظیمات زیرنویس دریافت نشد؛ دوباره امتحان کن.";
}

async function refreshLockedSubtitleMenu(env: Env, base: Record<string, unknown>): Promise<void> {
  try { await editSubtitleMenu(env, await subtitleMenuRequest(env, { ...base, op: "get" })); }
  catch { console.warn("locked subtitle menu refresh failed"); }
}

async function blockSubtitleWithoutPlan(env: Env, callback: TelegramCallbackQuery, menu: SubtitleMenu,
  base: Record<string, unknown>): Promise<boolean> {
  if (!billingEnabled(env)) return false;
  const account = await billingAction<BillingAccount>(env, menu.userId, { op: "account" });
  if (account.expires > Date.now()) return false;
  await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id,
    text: "برای فعال‌کردن زیرنویس اول اشتراک بگیر\nبرای خرید /buy رو بزن", show_alert: true });
  if (!menu.consumed) {
    const disabled = menu.preference.enabled ? await subtitleMenuRequest(env, { ...base, op: "enable", enabled: false }) : menu;
    await editSubtitleMenu(env, disabled).catch(() => console.warn("subtitle menu refresh failed"));
  }
  return true;
}

async function handleSubtitleCallback(env: Env, callback: TelegramCallbackQuery): Promise<Response> {
  const match = /^(ytst|ytsl|ytsp)\|([A-Za-z0-9_-]{11})\|(\d+)\|(\d+)\|([a-z0-9]+)$/.exec(callback.data || "");
  const owner = match ? parseQualityCallback(`ytq|${match[2]}|360|${match[3]}|${match[4]}`) : null;
  if (!owner || !callback.message || callback.from.id !== owner.userId ||
      (match![1] === "ytst" ? !/^[01]$/.test(match![5]) : match![1] === "ytsl" ? !isSubtitleLanguage(match![5]) : !/^(open|back)$/.test(match![5]))) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id,
      text: "این انتخاب برای شما معتبر نیست.", show_alert: true });
    return Response.json({ ok: true });
  }
  const base = { userId: owner.userId, chatId: callback.message.chat.id, messageId: callback.message.message_id,
    videoId: owner.videoId, requestMessageId: owner.requestMessageId };
  try {
    const action = match![1], value = match![5];
    const current = await subtitleMenuRequest(env, { ...base, op: "get" });
    if (current.locked) {
      await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id,
        text: SUBTITLE_LOCK_NOTICE, show_alert: true });
      await editSubtitleMenu(env, current).catch(() => { console.warn("locked subtitle menu refresh failed"); });
      return Response.json({ ok: true });
    }
    if ((action === "ytsl" || action === "ytst" && value === "1" || action === "ytsp" && value === "open") &&
        await blockSubtitleWithoutPlan(env, callback, current, base)) return Response.json({ ok: true });
    let menu = action === "ytsp" ? current : await subtitleMenuRequest(env, { ...base, op: action === "ytst" ? "enable" : "language",
      ...(action === "ytst" ? { enabled: value === "1" } : action === "ytsl" ? { language: value } : {}) });
    if (action === "ytsp" && value === "back" && !menu.preference.language)
      menu = await subtitleMenuRequest(env, { ...base, op: "enable", enabled: false });
    const picker = (action === "ytsp" && value === "open") || (menu.preference.enabled && !menu.preference.language);
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id });
    await editSubtitleMenu(env, menu, picker);
  } catch (error) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id,
      text: subtitleMenuError(error), show_alert: true });
    if (error instanceof Error && error.message === "SUBTITLE_LOCKED")
      await refreshLockedSubtitleMenu(env, base);
  }
  return Response.json({ ok: true });
}

async function openDeliveredSubtitles(env: Env, callback: TelegramCallbackQuery): Promise<Response> {
  const message = callback.message;
  const ig = /^mss\|(p|s)\|([A-Za-z0-9_-]{1,24})\|(\d{1,2})\|(\d+)\|([a-f0-9]{16})$/.exec(callback.data || "");
  const pin = /^mss\|n\|(\d{1,2})\|(\d+)\|([a-f0-9]{16})$/.exec(callback.data || "");
  const owner = Number(ig?.[4] || pin?.[2]);
  let mediaRequest: SubtitleMenu["mediaRequest"];
  if (message?.video && owner === callback.from.id && ig) {
    const expected = (await instagramSignature(env.BOT_TOKEN, `subtitle-entry:${message.chat.id}:${owner}:${ig[1]}:${ig[2]}:${ig[3]}`)).slice(0,16);
    if (equalSignature(expected, ig[5]) && (ig[1] === "p" || /^\d+$/.test(ig[2]))) mediaRequest = ig[1] === "p"
      ? { shortcode: ig[2], index: Number(ig[3]), url: `https://www.instagram.com/p/${ig[2]}/` }
      : { instagram: { kind: "replay", mediaId: ig[2] } };
  } else if (message?.video && owner === callback.from.id && pin) {
    const source = parseSocialUrl((message.caption || "").split("\n").at(-1) || "");
    if (source?.platform === "pinterest" && Number(pin[1]) < 20 && equalSignature(pin[3],
      (await instagramSignature(env.BOT_TOKEN, `social-audio:${message.chat.id}:${owner}:${pin[1]}:${source.url}`)).slice(0,16)))
      mediaRequest = { social: { platform: "pinterest", url: source.url, itemIndex: Number(pin[1]) } };
  }
  if (!mediaRequest || !message) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, text: "این انتخاب برای شما معتبر نیست.", show_alert: true });
    return Response.json({ ok: true });
  }
  try {
    const menu = await subtitleMenuRequest(env, { op: "open", userId: owner, chatId: message.chat.id, messageId: message.message_id,
      menu: { videoId: crypto.randomUUID().replace(/-/g, "").slice(0,11), requestMessageId: message.message_id, userId: owner,
        chatId: message.chat.id, messageId: message.message_id, mediaJobId: `igdl-${message.chat.id}-${message.message_id}-${owner}`,
        mediaSource: pin ? "pinterest" : "instagram", title: pin ? "Pinterest" : "Instagram", mediaRequest,
        baseButtons: (message.reply_markup?.inline_keyboard || []).filter(row => !row.some(b=>/^(mss|msd|ytst|ytsl|ytsp)\|/.test(b.callback_data || ""))),
        qualities: [], audioAvailable: false, preference: { enabled: false }, createdAt: Date.now() } });
    const base = { userId: owner, chatId: message.chat.id, messageId: message.message_id,
      videoId: menu.videoId, requestMessageId: menu.requestMessageId };
    if (!menu.locked && await blockSubtitleWithoutPlan(env, callback, menu, base)) return Response.json({ ok: true });
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id,
      ...(menu.locked ? { text: SUBTITLE_LOCK_NOTICE, show_alert: true } : {}) });
    const selected = menu.locked ? menu : await subtitleMenuRequest(env, { ...base, op: "enable", enabled: true });
    await editSubtitleMenu(env, selected, selected.preference.enabled && !selected.preference.language);
  } catch (error) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, text: subtitleMenuError(error), show_alert: true });
  }
  return Response.json({ ok: true });
}

async function handleMediaSubtitleDownload(env: Env, callback: TelegramCallbackQuery): Promise<Response> {
  const match = /^msd\|([A-Za-z0-9_-]{11})\|(\d+)\|(\d+)$/.exec(callback.data || "");
  if (!match || !callback.message || callback.from.id !== Number(match[3])) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, text: "این انتخاب برای شما معتبر نیست.", show_alert: true });
    return Response.json({ ok: true });
  }
  const base = { videoId: match[1], requestMessageId: Number(match[2]), userId: callback.from.id,
    chatId: callback.message.chat.id, messageId: callback.message.message_id };
  try {
    const menu = await subtitleMenuRequest(env, { ...base, op: "media-get" });
    if (!menu.mediaSource || !menu.mediaJobId || !menu.mediaRequest) throw new Error("SUBTITLE_MENU_EXPIRED");
    if (menu.locked && !menu.consumed) throw new Error("SUBTITLE_LOCKED");
    if (await blockSubtitleWithoutPlan(env, callback, menu, base)) return Response.json({ ok: true });
    if (menu.preference.enabled && !menu.preference.language) { await editSubtitleMenu(env, menu, true); return Response.json({ ok: true }); }
    if (menu.preference.enabled && (!env.ELEVEN_API?.trim() || !env.GPT_API?.trim())) throw new Error("SUBTITLE_SETTINGS_UNAVAILABLE");
    if (!menu.preference.enabled) {
      await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, text: "اول زیرنویس را فعال کن.", show_alert: true });
      return Response.json({ ok: true });
    }
    const selected = await subtitleMenuRequest(env, { ...base, op: "media-take", expected: menu.preference });
    if (!selected.preference.enabled || !selected.preference.language || !menu.mediaRequest) throw new Error("SUBTITLE_SETTINGS_UNAVAILABLE");
    const job: YoutubeDownloadJob = { id: menu.mediaJobId, chatId: menu.chatId, requestMessageId: menu.messageId,
      userId: menu.userId, url: menu.mediaRequest.url || "", subtitle: selected.preference.language, mediaSubtitleChosen: true, sharedCacheVersion: 1,
      ...(menu.mediaRequest.instagram ? { instagram: menu.mediaRequest.instagram } : {}),
      ...(menu.mediaRequest.shortcode ? { instagramPostRequest: { shortcode: menu.mediaRequest.shortcode }, subtitlePostIndex: menu.mediaRequest.index } : {}),
      ...(menu.mediaRequest.social ? { social: menu.mediaRequest.social } : {}), language: currentLanguage() };
    try { await env.YOUTUBE_DOWNLOAD_WORKFLOW.create({ id: job.id, params: job }); }
    catch (error) { if (!/already|exists|duplicate|conflict/i.test(String(error))) throw error; }
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id });
  } catch (error) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, text: subtitleMenuError(error), show_alert: true });
    if (error instanceof Error && error.message === "SUBTITLE_LOCKED") await refreshLockedSubtitleMenu(env, base);
  }
  return Response.json({ ok: true });
}

async function handleQualityCallback(
  env: Env,
  update: TelegramUpdate,
  callback: TelegramCallbackQuery,
): Promise<Response> {
  const parsed = parseQualityCallback(callback.data);
  if (!parsed || !callback.message) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callback.id, _errorUserId: callback.from?.id,
      text: "این انتخاب دیگه معتبر نیست.",
      show_alert: false,
    });
    return Response.json({ ok: true });
  }

  if (callback.from.id !== parsed.userId) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callback.id, _errorUserId: callback.from?.id,
      text: "این دکمه برای شما نیست.",
      show_alert: true,
    });
    return Response.json({ ok: true });
  }

  let subtitle: SubtitleLanguage | undefined;
  if (parsed.quality) {
    const base = { userId: parsed.userId, chatId: callback.message.chat.id, messageId: callback.message.message_id,
      videoId: parsed.videoId, requestMessageId: parsed.requestMessageId };
    try {
      const menu = await subtitleMenuRequest(env, { ...base, op: "get" });
      if (!menu.qualities.includes(parsed.quality)) throw new Error("SUBTITLE_MENU_EXPIRED");
      if (menu.preference.enabled && await blockSubtitleWithoutPlan(env, callback, menu, base)) return Response.json({ ok: true });
      if (menu.preference.enabled && !menu.preference.language) {
        await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, text: "اول زبان زیرنویس را انتخاب کن." });
        await editSubtitleMenu(env, menu, true);
        return Response.json({ ok: true });
      }
      if (menu.preference.enabled && (!env.ELEVEN_API?.trim() || !env.GPT_API?.trim())) {
        await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id,
          text: "سرویس زیرنویس تنظیم نشده است.", show_alert: true });
        return Response.json({ ok: true });
      }
      const selected = await subtitleMenuRequest(env, { ...base, op: "take", expected: menu.preference });
      subtitle = selected.preference.enabled ? selected.preference.language : undefined;
    } catch (error) {
      await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id,
        text: subtitleMenuError(error), show_alert: true });
      if (error instanceof Error && error.message === "SUBTITLE_LOCKED")
        await refreshLockedSubtitleMenu(env, base);
      return Response.json({ ok: true });
    }
  }

  const job: YoutubeDownloadJob = {
    id: `ytdl-${callback.message.chat.id}-${parsed.requestMessageId}-${parsed.userId}`,
    chatId: callback.message.chat.id,
    requestMessageId: parsed.requestMessageId,
    userId: parsed.userId,
    url: `https://www.youtube.com/watch?v=${parsed.videoId}`,
    quality: parsed.quality,
    audioMode: parsed.audioMode,
    ...(subtitle ? { subtitle } : {}),
    statusMessageId: callback.message.message_id,
    ...(parsed.quality && callback.message.chat.type === "private" && isAdmin(env, callback.from.id)
      ? { downloadWidget: { threadId: callback.message.message_thread_id } } : {}),
  };
  const selectionText = formatSelection(job);

  await trackJob(env, job, "pending");
  try {
    await env.YOUTUBE_DOWNLOAD_WORKFLOW.create({ id: job.id, params: { ...job, language: isLanguage(job.language) ? job.language : currentLanguage() } });
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callback.id, _errorUserId: callback.from?.id,
      text: `${selectionText} انتخاب شد`,
      show_alert: false,
    });
    await safeTelegramCall(env.BOT_TOKEN, "editMessageText", {
      chat_id: job.chatId,
      message_id: job.statusMessageId,
      text: `⏳ ${selectionText} انتخاب شد؛ دانلود شروع شد…`,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/already|exists|duplicate|conflict/i.test(detail)) {
      await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", {
        callback_query_id: callback.id, _errorUserId: callback.from?.id,
        text: "دانلود این درخواست قبلاً شروع شده؛ برای دانلود دوباره لینک رو بفرست.",
        show_alert: false,
      });
    } else {
      await trackJob(env, job, "failed", { detail: "شروع دانلود ناموفق بود." });
      console.error("youtube download workflow create failed", { jobId: job.id, detail });
      await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", {
        callback_query_id: callback.id, _errorUserId: callback.from?.id,
        text: "شروع دانلود ناموفق بود. دوباره لینک رو بفرست.", _errorDetail: redactDiagnostic(detail, env),
        show_alert: true,
      });
    }
  }

  return Response.json({ ok: true });
}

export async function queueInstagramDm(env: Pick<Env, "BOT_TOKEN" | "YOUTUBE_DOWNLOAD_WORKFLOW"> & Partial<Pick<Env, "ADMIN_STATS">>, dm: InstagramDm, chatId: number, replyTo = 0): Promise<void> {
  const digest = await instagramSignature(env.BOT_TOKEN, JSON.stringify([dm.accountId, dm.conversationId, dm.messageId]));
  // The number encodes the inbox identity and cannot collide with Telegram's message IDs.
  const id = `igdl-${chatId}-${BigInt("0x" + digest.slice(0, 32))}-${chatId}`;
  try {
    await env.YOUTUBE_DOWNLOAD_WORKFLOW.create({ id, params: { id, chatId, userId: chatId, requestMessageId: replyTo,
      url: dm.permalink || "", instagramDm: dm, language: await userLanguage(env, chatId) } });
  } catch (error) {
    if (!/already|exists|duplicate|conflict/i.test(error instanceof Error ? error.message : String(error))) throw error;
  }
}

async function createInstagramWorkflow(env: Env, update: TelegramUpdate, target?: InstagramVideoTarget, recognition?: RecognitionInput, playlist?: PlaylistInput, social?: SocialInput, bandcamp?: BandcampInput, reddit?: RedditInput): Promise<Response> {
  const message = update.message!;
  const user = trackedUser(message);
  const userId = user?.id ?? message.chat.id;
  const job: YoutubeDownloadJob = {
    id: `igdl-${message.chat.id}-${message.message_id}-${userId}${target?.musicVideoId ? `-music-${target.musicVideoId}` : target?.kind === "audio" ? target.recognizeMusic ? "-song" : "-audio" : ""}`, chatId: message.chat.id,
    requestMessageId: message.message_id, userId, url: "", instagram: target,
    ...(social || reddit ? {sharedCacheVersion:1 as const} : {}),
    ...(recognition ? { recognition } : {}),
    ...(playlist ? { playlist } : {}),
    ...(social ? { social } : {}),
    ...(bandcamp ? { bandcamp: { ...bandcamp, selectQuality: true } } : {}),
    ...(reddit ? { reddit } : {}),
  };
  await trackJob(env, job, "pending");
  try {
    await env.YOUTUBE_DOWNLOAD_WORKFLOW.create({ id: job.id, params: { ...job, language: isLanguage(job.language) ? job.language : currentLanguage() } });
  } catch (error) {
    if (!/already|exists|duplicate|conflict/i.test(error instanceof Error ? error.message : String(error))) {
      if (bandcamp) console.error("bandcamp request failed", { jobId: job.id, phase: "workflow_create", ...bandcampFailureDiagnostic(error, env) });
      await trackJob(env, job, "failed", { detail: "شروع دریافت فایل ناموفق بود." });
      await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: message.chat.id, text: "❌ شروع دریافت فایل ناموفق بود؛ درخواست را دوباره بفرست." });
    }
  }
  return Response.json({ ok: true });
}

async function bandcampQualityCallback(env: Env, callback: TelegramCallbackQuery): Promise<Response> {
  const match = /^bcq\|(\d{1,10})\|(\d{1,16})\|([0-9])\|(\d{10})\|([a-f0-9]{16})$/.exec(callback.data || "");
  const chatId = callback.message?.chat.id;
  if (!match || chatId === undefined || callback.from.id !== Number(match[2]) || Number(match[4]) < Math.floor(Date.now() / 1000)) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, _errorUserId: callback.from.id,
      text: "این انتخاب منقضی شده یا برای شما نیست؛ لینک خودت را دوباره بفرست.", show_alert: true });
    return Response.json({ ok: true });
  }
  const value = `bandcamp:${chatId}:${match[1]}:${match[2]}:${match[3]}:${match[4]}`;
  const signature = (await instagramSignature(env.BOT_TOKEN, value)).slice(0, 16);
  if (!equalSignature(match[5], signature)) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, text: "انتخاب کیفیت معتبر نیست.", show_alert: true });
    return Response.json({ ok: true });
  }
  try {
    const workflow = await env.YOUTUBE_DOWNLOAD_WORKFLOW.get(`igdl-${chatId}-${match[1]}-${match[2]}`);
    await workflow.sendEvent({ type: "bandcamp-quality", payload: { index: Number(match[3]) } });
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, text: "🎵 کیفیت انتخاب شد؛ در حال آماده‌سازی…" });
  } catch {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id,
      text: "این انتخاب منقضی شده است؛ لینک Bandcamp را دوباره بفرست.", show_alert: true });
  }
  return Response.json({ ok: true });
}

async function stopInstagramRecording(env: Env, callback: TelegramCallbackQuery): Promise<Response> {
  const match = /^igs\|(\d+)\|(\d+)\|([a-f0-9]{16})$/.exec(callback.data || "");
  const chatId = callback.message?.chat.id;
  let text = "این دکمه معتبر نیست یا برای شما نیست.";
  if (match && chatId && callback.from.id === Number(match[2])) {
    const signature = (await instagramSignature(env.BOT_TOKEN, `stop:${chatId}:${match[1]}:${match[2]}`)).slice(0, 16);
    if (equalSignature(signature, match[3])) {
      // Acknowledge immediately; the capture process finalizes its file separately.
      await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, _errorUserId: callback.from?.id, text: "درخواست توقف ارسال شد…" });
      try {
        const id = `igdl-${chatId}-${match[1]}-${match[2]}`;
        const lease = await downloadPool(env).lookup(id);
        const result = lease
          ? await pooledContainer(env, { containerIndex: lease.instance }).instagramRequest("stop", { id })
          : { ok: false, message: "ضبط قبلاً تمام شده یا در حال ارسال است." };
        if (!result.ok) await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: chatId, text: result.message || "ضبط قبلاً تمام شده یا در حال ارسال است." });
      } catch {
        await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: chatId, text: "❌ ارتباط با ضبط‌کننده برقرار نشد؛ ممکن است ضبط پایان یافته یا سرور ری‌استارت شده باشد." });
      }
      return Response.json({ ok: true });
    }
  }
  await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, _errorUserId: callback.from?.id, text, show_alert: true });
  return Response.json({ ok: true });
}

function musicQuery(text: string): string | null {
  if (/https?:\/\//i.test(text)) return null;
  const explicit = /^\/(?:music|song)(?:@[A-Za-z0-9_]+)?\s+(.+)$/is.exec(text);
  if (text.startsWith("/") && !explicit) return null;
  const query = (explicit?.[1] || text.replace(/^(?:دانلود\s+)?(?:آهنگ|اهنگ|موزیک|موسیقی)\s+/u, "")).replace(/\s+/g, " ").trim();
  return query.length >= 2 && query.length <= 200 ? query : null;
}

async function musicSelection(env: Env, update: TelegramUpdate, callback: TelegramCallbackQuery): Promise<Response> {
  const match = /^msc\|([A-Za-z0-9_-]{11})\|(\d+)\|(\d{10})\|([a-f0-9]{16})$/.exec(callback.data || "");
  const message = callback.message;
  if (!match || !message || callback.from.id !== Number(match[2])) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, _errorUserId: callback.from?.id, text: "این انتخاب برای درخواست‌کنندهٔ آهنگ است.", show_alert: true });
    return Response.json({ ok: true });
  }
  const [, videoId, owner, expiry, signature] = match;
  const expected = (await instagramSignature(env.BOT_TOKEN, `music-select:${message.chat.id}:${owner}:${videoId}:${expiry}`)).slice(0, 16);
  if (Number(expiry) < Date.now() / 1000 || Number(expiry) > Date.now() / 1000 + 86460 || !equalSignature(signature, expected)) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, _errorUserId: callback.from?.id, text: "این فهرست منقضی یا نامعتبر است؛ دوباره جست‌وجو کن.", show_alert: true });
    return Response.json({ ok: true });
  }
  await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, _errorUserId: callback.from?.id, text: "آهنگ انتخاب شد؛ دانلود شروع می‌شود." });
  return createInstagramWorkflow(env, { ...update, message: { ...message, from: callback.from } }, { kind: "music", musicVideoId: videoId });
}

function recognitionMedia(message: TelegramMessage): TelegramMedia | undefined {
  const media = message.voice || message.audio || message.video || message.video_note;
  if (media) return media;
  const document = message.document;
  if (document && (/^(audio|video)\//i.test(document.mime_type || "")
      || /\.(mp3|m4a|wav|ogg|opus|flac|aac|aiff|mp4|mov|mkv|webm|avi|wma)$/i.test(document.file_name || ""))) return document;
  return undefined;
}

async function recognizeMessage(env: Env, update: TelegramUpdate, media: TelegramMedia): Promise<Response> {
  if (typeof media.file_id !== "string" || !/^[A-Za-z0-9_-]{1,1024}$/.test(media.file_id)
      || (media.file_size !== undefined && (!Number.isSafeInteger(media.file_size) || media.file_size <= 0 || media.file_size > RECOGNITION_FILE_LIMIT))) {
    await safeTelegramCall(env.BOT_TOKEN, "sendMessage", {
      chat_id: update.message!.chat.id, reply_parameters: { message_id: update.message!.message_id, allow_sending_without_reply: true },
      text: "برای تشخیص آهنگ یک تکهٔ صوتی یا ویدیویی با حجم حداکثر 20 MB بفرست؛ 10 تا 30 ثانیه از بخش واضح آهنگ کافی است.",
    });
    return Response.json({ ok: true });
  }
  return createInstagramWorkflow(env, update, undefined, { fileId: media.file_id, ...(media.file_size ? { fileSize: media.file_size } : {}) });
}

async function instagramAudioCallback(env: Env, update: TelegramUpdate, callback: TelegramCallbackQuery): Promise<Response> {
  const findMusic = callback.data?.startsWith("igm|");
  const match = /^iga\|(p|s)\|([A-Za-z0-9_-]{1,20})\|(\d{1,3})\|(\d+)$/.exec((callback.data || "").replace(/^igm\|/, "iga|"));
  if (!match || !callback.message || callback.from.id !== Number(match[4]) || (match[1] === "s" && !/^\d+$/.test(match[2]))) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, _errorUserId: callback.from?.id, text: "این دکمه معتبر نیست یا برای شما نیست.", show_alert: true });
    return Response.json({ ok: true });
  }
  await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, _errorUserId: callback.from?.id, text: "در حال آماده‌سازی فایل صوتی…" });
  const target: InstagramVideoTarget = match[1] === "p" ? { kind: "audio", shortcode: match[2], videoIndex: Number(match[3]) } : { kind: "audio", mediaId: match[2] };
  if (findMusic) target.recognizeMusic = true;
  return createInstagramWorkflow(env, { ...update, message: { ...callback.message, from: callback.from } }, target);
}

async function socialAudioCallback(env: Env, update: TelegramUpdate, callback: TelegramCallbackQuery): Promise<Response> {
  const match = /^soa\|([0-9]|1[0-9])\|(\d+)\|([a-f0-9]{16})$/.exec(callback.data || "");
  const message = callback.message;
  const target = message ? parseSocialUrl((message.caption || "").split("\n").at(-1) || "") : null;
  if (!match || !message || !target || target.platform === "soundcloud" || callback.from.id !== Number(match[2])
      || !equalSignature((await instagramSignature(env.BOT_TOKEN, `social-audio:${message.chat.id}:${match[2]}:${match[1]}:${target.url}`)).slice(0, 16), match[3])) {
    await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, _errorUserId: callback.from?.id, text: "این دکمه معتبر نیست یا برای شما نیست.", show_alert: true });
    return Response.json({ ok: true });
  }
  await safeTelegramCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id, _errorUserId: callback.from?.id, text: "در حال آماده‌سازی فایل صوتی…" });
  return createInstagramWorkflow(env, { ...update, message: { ...message, from: callback.from } }, undefined, undefined, undefined,
    { ...target, audioOnly: true, itemIndex: Number(match[1]) });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const requestUrl = new URL(request.url);
    let apiSelection: InstagramApiSelection | undefined;

    const usageRequest = /^\/container-usage\/(\d+)$/.exec(requestUrl.pathname);
    if (request.method === "POST" && usageRequest) {
      const index = Number(usageRequest[1]);
      if (index < 0 || index >= POOL_INSTANCES) return new Response("Invalid container", { status: 400 });
      const expected = await instagramSignature(env.BOT_TOKEN, `usage:${index}`);
      if (!equalSignature(request.headers.get("x-admin-usage-token") || "", expected)) return new Response("Forbidden", { status: 403 });
      // Limit the body before decoding JSON, including requests without Content-Length.
      const reader = request.body?.getReader();
      if (!reader) return new Response("Invalid usage", { status: 400 });
      let size = 0;
      const chunks: Uint8Array[] = [];
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 200000) { await reader.cancel(); return new Response("Too large", { status: 413 }); }
        chunks.push(chunk.value);
      }
      try {
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const body = JSON.parse(new TextDecoder().decode(bytes)) as { samples: UsageSample[]; deliveries: MediaUsage[]; subtitleCharges?: SubtitleCharge[] };
        const ok = await recordUsage(env, body.samples, body.deliveries, [], body.subtitleCharges);
        return Response.json({ ok }, { status: ok ? 200 : 503 });
      } catch { return new Response("Invalid usage", { status: 400 }); }
    }

    // Only the assigned Container receives this capability. Sessions never go
    // into Workflow results, the media cache, logs, or a public read endpoint.
    const sessionRequest = /^\/telegram-session\/(\d+)$/.exec(requestUrl.pathname);
    if (request.method === "POST" && sessionRequest) {
      const index = Number(sessionRequest[1]);
      if (index < 0 || index >= POOL_INSTANCES) return new Response("Invalid container", { status: 400 });
      const expected = await instagramSignature(env.BOT_TOKEN, `telegram-session:${index}:${env.API_ID}:${env.API_HASH}`);
      if (!equalSignature(request.headers.get("x-telegram-session-token") || "", expected)) return new Response("Forbidden", { status: 403 });
      const text = await request.text();
      if (text.length > 1024) return new Response("Too large", { status: 413 });
      try {
        const body = JSON.parse(text) as { session: string };
        if (typeof body.session !== "string" || !/^1[A-Za-z0-9_=-]{300,500}$/.test(body.session)) return new Response("Invalid session", { status: 400 });
        await pooledContainer(env, { containerIndex: index }).saveTelegramSession(body.session);
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      } catch { return new Response("Session storage unavailable", { status: 503 }); }
    }

    const cacheRequest = /^\/media-cache\/((?:igdl|ytdl)--?\d+-\d+-\d+(?:-(?:audio|song|music-[A-Za-z0-9_-]{11}|profile-\d+))?)$/.exec(requestUrl.pathname);
    if (request.method === "POST" && cacheRequest) {
      const expected = await instagramSignature(env.BOT_TOKEN, `cache:${cacheRequest[1]}`);
      if (!equalSignature(request.headers.get("x-media-cache-token") || "", expected)) return new Response("Forbidden", { status: 403 });
      const reader = request.body?.getReader(), decoder = new TextDecoder();
      let text = "", size = 0;
      if (!reader) return new Response("Invalid cache request", {status:400});
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 128000) { await reader.cancel(); return new Response("Too large", {status:413}); }
        text += decoder.decode(chunk.value,{stream:true});
      }
      text += decoder.decode();
      try {
        const body = JSON.parse(text) as { op: "get" | "put" | "delete"; key: string; value?: TelegramCacheValue };
        const operation = body.op as string;
        const job = /^(?:igdl|ytdl)-(-?\d+)-(\d+)-(\d+)/.exec(cacheRequest[1])!;
        if (["billing-bytes", "billing-seconds", "billing-use", "billing-release"].includes(operation)) {
          const input = body.value as unknown as { amount?: number; id?: string; language?: Language; subtitle?: boolean };
          const userId = Number(job[3]), chatId = Number(job[1]);
          const language = isLanguage(input?.language) ? input.language : await userLanguage(env, userId);
          if (operation === "billing-bytes" || operation === "billing-seconds") {
            const kind = operation === "billing-bytes" ? "bytes" : "seconds";
            const result = await holdUsage(env, userId, kind, Number(input?.amount));
            if (!result.ok) await billingNotice(env, userId, language, kind === "bytes" ? "quota" : "noTime", chatId).catch(() => {});
            return Response.json({ ok: true, value: result });
          }
          await finishUsage(env, userId, input?.id || "", operation === "billing-use" ? "use" : "release",
            input?.amount, { language, chatId, subtitle: input?.subtitle });
          return Response.json({ ok: true, value: { ok: true } });
        }
        if ((body.op as string) === "subtitle-state") {
          return Response.json({ ok: true, value: await subtitleState(env, Number(job[3]), Number(job[1])) });
        }
        if (!["get", "put", "delete"].includes(body.op) || !/^[A-Za-z0-9:_-]{1,180}$/.test(body.key || "")) return new Response("Invalid cache request", { status: 400 });
        const value = body.key.startsWith("ready:")
          ? await telegramPostCache(env,body.op,body.key,body.value && "kind" in body.value ? body.value : undefined)
          : await telegramFileCache(env,body.op,body.key,body.value && !("kind" in body.value) ? body.value : undefined);
        return Response.json({ ok: true, value });
      } catch { return new Response("Invalid cache request", { status: 400 }); }
    }

    const apifyStory = /^\/instagram\/apify-events\/(igdl--?\d+-\d+-\d+)$/.exec(requestUrl.pathname);
    if (request.method === "POST" && apifyStory) {
      const expected = await instagramSignature(env.BOT_TOKEN, `apify-story:${apifyStory[1]}`);
      if (!equalSignature(request.headers.get("x-instagram-event-token") || "", expected))
        return new Response("Forbidden", { status: 403 });
      const body = await request.text();
      if (body.length > 4096) return new Response("Too large", { status: 413 });
      let payload: { runId: string; status: string };
      try { payload = JSON.parse(body); } catch { return new Response("Invalid event", { status: 400 }); }
      if (!payload || !/^[A-Za-z0-9]{6,40}$/.test(payload.runId)
          || !["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(payload.status))
        return new Response("Invalid event", { status: 400 });
      try {
        const instance = await env.YOUTUBE_DOWNLOAD_WORKFLOW.get(apifyStory[1]);
        await instance.sendEvent({ type: `apify-story-${payload.runId}`, payload: { runId: payload.runId, status: payload.status } });
        return Response.json({ ok: true });
      } catch { return new Response("Event delivery failed", { status: 503 }); }
    }

    const completion = /^\/instagram\/events\/(igdl--?\d+-\d+-\d+(?:-(?:audio|song|music-[A-Za-z0-9_-]{11}|profile-\d+))?)$/.exec(requestUrl.pathname);
    if (request.method === "POST" && completion) {
      const expected = await instagramSignature(env.BOT_TOKEN, `event:${completion[1]}`);
      if (!equalSignature(request.headers.get("x-instagram-event-token") || "", expected)) return new Response("Forbidden", { status: 403 });
      const body = await request.text();
      if (body.length > 4096) return new Response("Too large", { status: 413 });
      try {
        const payload = JSON.parse(body) as ContainerResult;
        if (typeof payload.ok !== "boolean") return new Response("Invalid event", { status: 400 });
        const options = payload.bandcampOptions === undefined ? undefined : bandcampOptions(payload.bandcampOptions);
        if (options === null) return new Response("Invalid Bandcamp options", { status: 400 });
        const stage = payload.bandcampStage;
        if (stage !== undefined && stage !== "options" && stage !== "prepared"
            || stage === "prepared" && options || stage === "options" && payload.ok && !options)
          return new Response("Invalid Bandcamp stage", { status: 400 });
        const instance = await env.YOUTUBE_DOWNLOAD_WORKFLOW.get(completion[1]);
        await instance.sendEvent({ type: stage === "prepared" ? "bandcamp-prepared" : "instagram-ready", payload: { ok: payload.ok, message: payload.message?.slice(0, 500),
          ...(options ? { bandcampOptions: options } : {}) } });
        return Response.json({ ok: true });
      } catch { return new Response("Event delivery failed", { status: 503 }); }
    }

    if (
      request.method === "POST" &&
      requestUrl.pathname === "/telegram/webhook" &&
      env.WEBHOOK_SECRET && request.headers.get("x-telegram-bot-api-secret-token") === env.WEBHOOK_SECRET
    ) {
      let update: TelegramUpdate | null = null;
      try {
        update = (await request.clone().json()) as TelegramUpdate;
      } catch {
        // Let the existing worker keep its current malformed-update behavior.
      }

      // Count every authenticated interaction once, including routes delegated to older handlers.
      const actor = update?.callback_query?.from || update?.message?.from;
      const activityText = (update?.message?.text || update?.message?.caption || "").trim();
      if (isAdmin(env, actor?.id) && update?.callback_query?.data?.startsWith("admin:usage") && env.YOUTUBE_DOWNLOADER_CONTAINER) {
        await Promise.allSettled(Array.from({ length: POOL_INSTANCES }, async (_, index) =>
          pooledContainer(env, { containerIndex: index }).refreshUsage()));
      }
      if (actor && !isAdmin(env, actor.id) && !update?.callback_query?.data?.startsWith("admin:")
          && !/^\/admin(?:@[A-Za-z0-9_]+)?$/i.test(activityText)) {
        const linkSent = Boolean(parseInstagramProfileCommand(activityText) || isInstagramDownloadLink(activityText) || extractYouTubeUrl(activityText)
          || parseRedditUrl(activityText) || parseBandcampUrl(activityText) || extractPornhubUrl(activityText) || parseSocialUrl(activityText) || parsePlaylist(activityText));
        await recordUserActivity(env, { id: actor.id, username: actor.username, firstName: actor.first_name, lastName: actor.last_name },
          linkSent, update?.update_id, isStartCommand(activityText));
      }

      if (update?.callback_query?.data?.startsWith("ytq|") || update?.callback_query?.data?.startsWith("yts|")) {
        return handleQualityCallback(env, update, update.callback_query);
      }
      if (update?.callback_query && /^mss\|/.test(update.callback_query.data || "")) return openDeliveredSubtitles(env, update.callback_query);
      if (update?.callback_query && /^msd\|/.test(update.callback_query.data || "")) return handleMediaSubtitleDownload(env, update.callback_query);
      if (update?.callback_query && /^(ytst|ytsl|ytsp)\|/.test(update.callback_query.data || "")) return handleSubtitleCallback(env, update.callback_query);
      if (update?.callback_query?.data?.startsWith("igs|")) return stopInstagramRecording(env, update.callback_query);
      if (update?.callback_query?.data?.startsWith("iga|")) return instagramAudioCallback(env, update, update.callback_query);
      if (update?.callback_query?.data?.startsWith("igm|")) return instagramAudioCallback(env, update, update.callback_query);
      if (update?.callback_query?.data?.startsWith("soa|")) return socialAudioCallback(env, update, update.callback_query);
      if (update?.callback_query?.data?.startsWith("msc|")) return musicSelection(env, update, update.callback_query);
      if (update?.callback_query?.data?.startsWith("bcq|")) return bandcampQualityCallback(env, update.callback_query);

      const message = update?.message;
      if (update && message) {
        const dmStart = await instagramDmStart(env, message, (dm, chatId, replyTo) => queueInstagramDm(env, dm, chatId, replyTo));
        if (dmStart) return dmStart;
        const searchResponse = await handleAdminUserSearchReply(env, message);
        if (searchResponse) return searchResponse;
        const text = (message.text || message.caption || "").trim();

        const profileCommand = parseInstagramProfileCommand(text);
        if (profileCommand || (isInstagramDownloadLink(text)
            && !parseInstagramVideoTarget(text) && !/^\/audio(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text))) {
          const settings = await instagramApiSettings(env);
          apiSelection = profileCommand?.kind === "story" || parseStoryTarget(text) ? settings.stories : settings.posts;
        }
        if (profileCommand) {
          const id = `igdl-${message.chat.id}-${message.message_id}-${message.from?.id || message.chat.id}`;
          const job: YoutubeDownloadJob = { id, chatId: message.chat.id, requestMessageId: message.message_id,
            userId: message.from?.id || message.chat.id, url: `https://www.instagram.com/${profileCommand.username}/`,
            instagramProfile: { username: profileCommand.username, kind: profileCommand.kind },
            ...(apiSelection ? { instagramApi: apiSelection } : {}) };
          try { await env.YOUTUBE_DOWNLOAD_WORKFLOW.create({ id, params: { ...job, language: isLanguage(job.language) ? job.language : currentLanguage() } }); }
          catch (error) {
            if (!/already|exists|duplicate|conflict/i.test(error instanceof Error ? error.message : String(error))) throw error;
          }
          return Response.json({ ok: true });
        }
        if (!profileCommand && /^(?:اینستاگرام\s+(?:استوری|پست)|\/(?:instastory|instapost)(?:@[A-Za-z0-9_]+)?)(?:\s|$)/i.test(text)) {
          await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: message.chat.id,
            text: "دستور را همراه یوزرنیم بفرست:\n/instastory username\n/instapost username\nاینستاگرام استوری username\nاینستاگرام پست username" });
          return Response.json({ ok: true });
        }

        const recognitionCommand = /^\/(?:recognize|shazam|findmusic)(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text);
        const inputMedia = recognitionMedia(message) || (recognitionCommand && message.reply_to_message ? recognitionMedia(message.reply_to_message) : undefined);
        if (recognitionCommand || (inputMedia && (!message.chat.type || message.chat.type === "private") && !text.startsWith("/"))) {
          if (inputMedia) return recognizeMessage(env, update, inputMedia);
          const instagram = parseInstagramAudioTarget(text);
          if (instagram) return createInstagramWorkflow(env, update, { ...instagram, recognizeMusic: true });
          await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: message.chat.id,
            text: "یک ویس، فایل صوتی یا ویدیو بفرست؛ یا روی فایل ریپلای کن و /shazam بنویس. برای اینستاگرام: /findmusic و لینک Reel یا Story." });
          return Response.json({ ok: true });
        }

        if (/^\/reddit(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text)) {
          const reddit = parseRedditUrl(text);
          if (reddit) return createInstagramWorkflow(env, update, undefined, undefined, undefined, undefined, undefined, reddit);
          await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: message.chat.id,
            text: "لینک پست عمومی Reddit را بفرست؛ ویدیو، عکس و گالری حداکثر ۲۰ فایلی پشتیبانی می‌شود." });
          return Response.json({ ok: true });
        }
        const bandcamp = parseBandcampUrl(text);
        if (bandcamp) return createInstagramWorkflow(env, update, undefined, undefined, undefined, undefined, bandcamp);
        if (/^\/bandcamp(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text)) {
          await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: message.chat.id,
            text: "لینک آهنگ یا آلبوم Bandcamp را بفرست؛ فعلاً آلبوم‌های حداکثر 20 آهنگی پشتیبانی می‌شوند." });
          return Response.json({ ok: true });
        }

        const reddit = parseRedditUrl(text);
        if (reddit) return createInstagramWorkflow(env, update, undefined, undefined, undefined, undefined, undefined, reddit);

        const social = parseSocialUrl(text);
        if (social) return createInstagramWorkflow(env, update, undefined, undefined, undefined, social);
        if (/^\/(?:x|twitter|pinterest|tiktok|soundcloud|aparat)(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text)) {
          await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: message.chat.id,
            text: "لینک یک پست X، یک Pin پینترست، ویدیو یا پست عکسی TikTok، یک آهنگ SoundCloud یا ویدیوی آپارات را بفرست. لینک پروفایل، بورد و پلی‌لیست پشتیبانی نمی‌شود." });
          return Response.json({ ok: true });
        }

        const playlist = parsePlaylist(text);
        if (playlist) return createInstagramWorkflow(env, update, undefined, undefined, playlist);
        if (/^\/playlist(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text)) {
          await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: message.chat.id,
            text: "لینک پلی‌لیست YouTube را بفرست؛ هر درخواست تا 20 آهنگ MP3 می‌فرستد.\nبرای ادامه: /playlist لینک 21-40" });
          return Response.json({ ok: true });
        }

        if (isStartCommand(text)) {
          await telegramCall(env.BOT_TOKEN, "sendMessage", {
            chat_id: message.chat.id,
            ...startMessage(),
          });
          return Response.json({ ok: true });
        }

        if (/^\/audio(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text)) {
          const target = parseInstagramAudioTarget(text);
          if (target) return createInstagramWorkflow(env, update, target);
          await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: message.chat.id, text: "بعد از /audio لینک ویدیوی اینستاگرام، X، TikTok، Pinterest یا آپارات را بفرست." });
          return Response.json({ ok: true });
        }
        const instagramTarget = parseInstagramVideoTarget(text);
        if (instagramTarget) return createInstagramWorkflow(env, update, instagramTarget);
        if (/^\/(live|replay)(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text)) {
          await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: message.chat.id, text: "ضبط لایو: /live username\nبازپخش: /replay و لینک پست، Reel یا TV\nهمچنین می‌توانی لینک مستقیم Live را بفرستی." });
          return Response.json({ ok: true });
        }
        const pornhubUrl = extractPornhubUrl(text);
        if (pornhubUrl) return createYoutubeInspectWorkflow(env, update, pornhubUrl, "pornhub");
        const youtubeUrl = extractYouTubeUrl(text);
        if (youtubeUrl) {
          return createYoutubeInspectWorkflow(env, update, youtubeUrl);
        }
        const query = musicQuery(text);
        if (query) return createInstagramWorkflow(env, update, { kind: "music", query });
        if (/^\/(music|song)(?:@[A-Za-z0-9_]+)?$/i.test(text)) {
          await safeTelegramCall(env.BOT_TOKEN, "sendMessage", { chat_id: message.chat.id, text: "اسم آهنگ و خواننده را بعد از /music بنویس؛ مثلاً /music Adele Hello" });
          return Response.json({ ok: true });
        }
      }
    }

    return storyWorker.fetch(request, { ...env,
      ...(apiSelection ? {
        INSTAGRAM_POST_PROVIDER: apiSelection.provider, INSTAGRAM_STORY_PROVIDER: apiSelection.provider,
        APIFY_API_TOKEN: apiSelection.provider === "apify" ? instagramApiToken(env, apiSelection) : undefined,
        BRIGHTDATA_API_KEY: apiSelection.provider === "brightdata" ? instagramApiToken(env, apiSelection) : undefined,
      } : {}),
      queueInstagramStory: async (target: StoryTarget, message: TelegramMessage) => {
        const userId = message.from?.id || message.chat.id;
        const id = `igdl-${message.chat.id}-${message.message_id}-${userId}`;
        const job: YoutubeDownloadJob = { id, chatId: message.chat.id, userId,
          requestMessageId: message.message_id, url: target.url,
          ...(apiSelection ? { instagramApi: apiSelection } : {}),
          instagramProfile: { username: target.kind === "story" ? target.username : "highlight", kind: "story", target } };
        try { await env.YOUTUBE_DOWNLOAD_WORKFLOW.create({ id, params: { ...job, language: isLanguage(job.language) ? job.language : currentLanguage() } }); }
        catch (error) {
          if (!/already|exists|duplicate|conflict/i.test(error instanceof Error ? error.message : String(error))) throw error;
        }
      },
      queueInstagramPost: async (post: Omit<InstagramPostUpload, "media" | "statusMessageId">) => {
        const id = `igdl-${post.chatId}-${post.requestMessageId}-${post.userId}`;
        const job: YoutubeDownloadJob = {
          id, chatId: post.chatId, requestMessageId: post.requestMessageId,
          userId: post.userId, url: post.url, sharedCacheVersion: 1,
          instagramPostRequest: { shortcode: post.shortcode },
          ...(apiSelection ? { instagramApi: apiSelection } : {}),
        };
        try { await env.YOUTUBE_DOWNLOAD_WORKFLOW.create({ id, params: { ...job, language: isLanguage(job.language) ? job.language : currentLanguage() } }); }
        catch (error) {
          if (!/already|exists|duplicate|conflict/i.test(error instanceof Error ? error.message : String(error))) throw error;
        }
      },
      uploadInstagramPost: async (post: InstagramPostUpload) => {
        const id = `igdl-${post.chatId}-${post.requestMessageId}-${post.userId}`;
        const job: YoutubeDownloadJob = { id, chatId: post.chatId, requestMessageId: post.requestMessageId,
          userId: post.userId, url: post.url, instagramPost: post, sharedCacheVersion: 1 };
        try { await env.YOUTUBE_DOWNLOAD_WORKFLOW.create({ id, params: { ...job, language: isLanguage(job.language) ? job.language : currentLanguage() } }); }
        catch (error) {
          if (!/already|exists|duplicate|conflict/i.test(error instanceof Error ? error.message : String(error))) throw error;
        }
      },
    } as any, ctx);
  },
} satisfies ExportedHandler<Env>;
