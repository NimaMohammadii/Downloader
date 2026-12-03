export const DAILY_DOWNLOAD_BYTES = 300_000_000;
export const PLAN_STARS = 47;
export const SUBTITLE_HOUR_STARS = 35;
export const PLAN_TOMAN = 180_000;
export const SUBTITLE_HOUR_TOMAN = 132_500;
export const MAX_EXTRA_HOURS = Math.floor(Number.MAX_SAFE_INTEGER / 3600);
const DAY = 86_400_000;
const PLAN_PERIOD = 30 * DAY;
const HOLD_PERIOD = 3 * 3_600_000;
const TEHRAN = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" });

type Purchase = { id: string; kind: "plan" | "hours"; hours: number; stars: number; created: number;
  charge: string | null; starts: number; expires: number; seconds: number; refunded: number };
type Hold = { id: string; kind: "bytes" | "seconds"; amount: number; day: string; created: number; until: number; state: string };
type Receipt = { id: string; kind: "plan" | "hours"; hours: number; amount: number; digest: string; status: string };
export type BillingAccount = { expires: number; bytes: number; seconds: number };

export async function billingStore(request: Request, storage: DurableObjectStorage): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const body = await request.json() as { op: string; id?: string; kind?: string; hours?: number; stars?: number;
    amount?: number; charge?: string; digest?: string; userId?: number };
  const sql = storage.sql;
  if (body.op === "toman-claim-digest") {
    if (!/^[a-f0-9]{64}$/.test(body.digest || "") || !Number.isSafeInteger(body.userId) || body.userId! < 1)
      return Response.json({ ok: false });
    sql.exec("CREATE TABLE IF NOT EXISTS toman_uploaded_digests (digest TEXT PRIMARY KEY, owner INTEGER NOT NULL)");
    return Response.json(storage.transactionSync(() => {
      sql.exec("INSERT OR IGNORE INTO toman_uploaded_digests VALUES (?,?)", body.digest!, body.userId!);
      return { ok: sql.exec<{ owner: number }>("SELECT owner FROM toman_uploaded_digests WHERE digest=?", body.digest!).one().owner === body.userId };
    }));
  }
  sql.exec(`CREATE TABLE IF NOT EXISTS billing_purchases (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, hours INTEGER NOT NULL, stars INTEGER NOT NULL, created INTEGER NOT NULL,
    charge TEXT UNIQUE, starts INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL DEFAULT 0,
    seconds INTEGER NOT NULL DEFAULT 0, refunded INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS billing_holds (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, amount INTEGER NOT NULL, day TEXT NOT NULL, created INTEGER NOT NULL,
    until INTEGER NOT NULL, state TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS billing_holds_account ON billing_holds(day,kind,state);
  CREATE TABLE IF NOT EXISTS billing_subtitle_debits (
    hold TEXT NOT NULL, purchase TEXT NOT NULL, seconds INTEGER NOT NULL, PRIMARY KEY(hold,purchase)
  );`);
  const now = Date.now();
  const day = TEHRAN.format(now);
  const planEnd = (before: number) => sql.exec<{ expires: number }>(
    "SELECT COALESCE(MAX(expires),0) AS expires FROM billing_purchases WHERE kind='plan' AND charge IS NOT NULL AND refunded=0 AND starts<=?",
    before).one().expires;
  const enabled = () => planEnd(now);
  const grants = () => sql.exec<Purchase>(
    "SELECT * FROM billing_purchases WHERE charge IS NOT NULL AND refunded=0 AND starts<=? AND (expires=0 OR expires>?) AND seconds>0 ORDER BY CASE WHEN expires=0 THEN 1 ELSE 0 END, expires, created",
    now, now).toArray();
  const availableBytes = () => Math.max(0, DAILY_DOWNLOAD_BYTES - sql.exec<{ used: number }>(
    "SELECT COALESCE(SUM(amount),0) AS used FROM billing_holds WHERE day=? AND kind='bytes' AND (state='used' OR (state='held' AND until>?))",
    day, now).one().used);
  const account = (): BillingAccount => ({ expires: enabled(), bytes: availableBytes(),
    seconds: grants().reduce((sum, grant) => sum + grant.seconds, 0) });
  const id = body.id || "";
  const validId = /^[a-f0-9]{32}$/.test(id);
  const validCharge = typeof body.charge === "string" && body.charge.length > 0 && body.charge.length <= 256;
  const grant = (orderId: string, kind: "plan" | "hours", hours: number, charge: string) => {
    const starts = kind === "plan" ? Math.max(now, planEnd(Number.MAX_SAFE_INTEGER)) : now;
    sql.exec("UPDATE billing_purchases SET charge=?,starts=?,expires=?,seconds=? WHERE id=?",
      charge, starts, kind === "plan" ? starts + PLAN_PERIOD : 0, hours * 3600, orderId);
  };
  if (body.op.startsWith("toman-")) {
    sql.exec(`CREATE TABLE IF NOT EXISTS toman_web_login (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS toman_receipts (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, hours INTEGER NOT NULL, amount INTEGER NOT NULL,
        digest TEXT NOT NULL UNIQUE, status TEXT NOT NULL, created INTEGER NOT NULL
      );`);
    const digest = body.digest || "";
    const validDigest = /^[a-f0-9]{64}$/.test(digest);
    return Response.json(storage.transactionSync(() => {
      if (body.op === "toman-login-issue" && validDigest) {
        sql.exec("DELETE FROM toman_web_login");
        sql.exec("INSERT INTO toman_web_login VALUES (?,?)", digest, now + 600_000);
        return { ok: true };
      }
      if (body.op === "toman-login-use" && validDigest) {
        const valid = sql.exec("SELECT hash FROM toman_web_login WHERE hash=? AND expires>?", digest, now).toArray().length > 0;
        if (valid) sql.exec("DELETE FROM toman_web_login WHERE hash=?", digest);
        return { ok: valid };
      }
      if (body.op === "toman-status") return { receipt: sql.exec<Receipt>(
        "SELECT id,kind,hours,amount,digest,status FROM toman_receipts ORDER BY created DESC LIMIT 1").toArray()[0]?.status ?? null,
        active: enabled() > now };
      if (body.op === "toman-submit" && validId && validDigest) {
        const kind = body.kind;
        const hours = kind === "plan" ? 1 : body.hours;
        if ((kind !== "plan" && kind !== "hours") || !Number.isSafeInteger(hours) || hours! < 1 ||
          hours! > Math.floor(Number.MAX_SAFE_INTEGER / SUBTITLE_HOUR_TOMAN) ||
          (kind === "hours" && enabled() <= now)) return { ok: false, code: "invalid" };
        const amount = kind === "plan" ? PLAN_TOMAN : hours! * SUBTITLE_HOUR_TOMAN;
        if (sql.exec("SELECT id FROM toman_receipts WHERE status='pending' LIMIT 1").toArray().length)
          return { ok: false, code: "pending" };
        const previous = sql.exec<Receipt>("SELECT * FROM toman_receipts WHERE digest=?", digest).toArray()[0];
        if (previous?.status === "delivery_failed" && previous.kind === kind && previous.hours === hours) {
          sql.exec("UPDATE toman_receipts SET status='pending' WHERE id=?", previous.id);
          return { ok: true, id: previous.id, amount };
        }
        if (previous) return { ok: false, code: "pending" };
        sql.exec("INSERT INTO toman_receipts VALUES (?,?,?,?,?,'pending',?)", id, kind, hours!, amount, digest, now);
        return { ok: true, id, amount };
      }
      if (body.op === "toman-failed" && validId) {
        sql.exec("UPDATE toman_receipts SET status='delivery_failed' WHERE id=? AND status='pending'", id);
        return { ok: true };
      }
      if (body.op === "toman-duplicate" && validId) {
        sql.exec("UPDATE toman_receipts SET status='rejected' WHERE id=? AND status='pending'", id);
        return { ok: true };
      }
      if ((body.op === "toman-approve" || body.op === "toman-reject") && validId) {
        const receipt = sql.exec<Receipt>("SELECT * FROM toman_receipts WHERE id=?", id).toArray()[0];
        if (!receipt || !["pending", "delivery_failed"].includes(receipt.status)) return { ok: false };
        const approved = body.op === "toman-approve";
        if (approved) {
          sql.exec("INSERT INTO billing_purchases(id,kind,hours,stars,created) VALUES (?,?,?,0,?)", id, receipt.kind, receipt.hours, now);
          grant(id, receipt.kind, receipt.hours, "toman:" + id);
        }
        sql.exec("UPDATE toman_receipts SET status=? WHERE id=?", approved ? "approved" : "rejected", id);
        return { ok: true, kind: receipt.kind, hours: receipt.hours, amount: receipt.amount };
      }
      return { ok: false };
    }));
  }
  return Response.json(storage.transactionSync(() => {
    // Return unused subtitle time to its original grant. Expired and refunded grants stay unavailable.
    sql.exec(`UPDATE billing_purchases SET seconds=seconds+COALESCE((
      SELECT SUM(d.seconds) FROM billing_subtitle_debits d JOIN billing_holds h ON d.hold=h.id
      WHERE d.purchase=billing_purchases.id AND h.state='held' AND h.until<=?),0)`, now);
    sql.exec("UPDATE billing_holds SET state='released' WHERE state='held' AND until<=?", now);
    sql.exec("DELETE FROM billing_subtitle_debits WHERE hold IN (SELECT id FROM billing_holds WHERE created<?)", now - 7 * DAY);
    sql.exec("DELETE FROM billing_holds WHERE created<?", now - 7 * DAY);
    sql.exec("DELETE FROM billing_purchases WHERE charge IS NULL AND created<?", now - 7 * DAY);
    if (body.op === "account") return account();
    if (body.op === "order" && validId) {
      const hours = body.kind === "plan" ? 1 : body.hours;
      if (!Number.isSafeInteger(hours) || hours! < 1 || hours! > MAX_EXTRA_HOURS ||
          (body.kind !== "plan" && (body.kind !== "hours" || enabled() <= now))) return { ok: false };
      const stars = body.kind === "plan" ? PLAN_STARS : hours! * SUBTITLE_HOUR_STARS;
      sql.exec("INSERT INTO billing_purchases(id,kind,hours,stars,created) VALUES (?,?,?,?,?)", id, body.kind, hours!, stars, now);
      return { ok: true, stars };
    }
    if (body.op === "refund" && validCharge) {
      sql.exec("UPDATE billing_purchases SET refunded=1 WHERE charge=?", body.charge!);
      return { ok: true };
    }
    if ((body.op === "checkout" || body.op === "paid") && validId) {
      const order = sql.exec<Purchase>("SELECT * FROM billing_purchases WHERE id=?", id).toArray()[0];
      if (!order || order.stars !== body.stars) return { ok: false };
      if (body.op === "checkout") return { ok: !order.charge && order.created > now - DAY &&
        (order.kind === "plan" || enabled() > now) };
      if (!validCharge) return { ok: false };
      if (order.charge) return { ok: order.charge === body.charge, changed: false };
      grant(id, order.kind, order.hours, body.charge!);
      return { ok: true, changed: true };
    }
    if (body.op === "hold" && validId && (body.kind === "bytes" || body.kind === "seconds") &&
        Number.isSafeInteger(body.amount) && body.amount! > 0) {
      const amount = body.amount!;
      if (body.kind === "bytes" && enabled() > now) return { ok: true, unlimited: true };
      const credits = body.kind === "seconds" ? grants() : [];
      if (body.kind === "bytes" ? amount > availableBytes() :
        enabled() <= now || amount > credits.reduce((sum, grant) => sum + grant.seconds, 0)) return { ok: false };
      sql.exec("INSERT INTO billing_holds VALUES (?,?,?,?,?,?,'held')", id, body.kind, amount, day, now, now + HOLD_PERIOD);
      let left = amount;
      for (const grant of credits) {
        const seconds = Math.min(left, grant.seconds);
        sql.exec("UPDATE billing_purchases SET seconds=seconds-? WHERE id=?", seconds, grant.id);
        sql.exec("INSERT INTO billing_subtitle_debits VALUES (?,?,?)", id, grant.id, seconds);
        left -= seconds;
        if (!left) break;
      }
      return { ok: true, id };
    }
    if ((body.op === "use" || body.op === "release") && validId) {
      const hold = sql.exec<Hold>("SELECT * FROM billing_holds WHERE id=?", id).toArray()[0];
      if (!hold || hold.state !== "held") return { ok: true, changed: false };
      if (body.op === "release" && hold.kind === "seconds")
        sql.exec(`UPDATE billing_purchases SET seconds=seconds+(
          SELECT seconds FROM billing_subtitle_debits WHERE hold=? AND purchase=billing_purchases.id)
          WHERE id IN (SELECT purchase FROM billing_subtitle_debits WHERE hold=?)`, id, id);
      sql.exec("UPDATE billing_holds SET state=?, amount=? WHERE id=?", body.op === "use" ? "used" : "released",
        hold.kind === "bytes" && Number.isSafeInteger(body.amount) && body.amount! > 0 ? Math.min(body.amount!, hold.amount) : hold.amount, id);
      return { ok: true, changed: true, seconds: account().seconds };
    }
    return { ok: false };
  }));
}
