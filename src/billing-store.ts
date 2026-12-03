export const DAILY_DOWNLOAD_BYTES = 300_000_000;
export const PLAN_STARS = 47;
export const SUBTITLE_HOUR_STARS = 35;
export const MAX_EXTRA_HOURS = Math.floor(Number.MAX_SAFE_INTEGER / 3600);
const DAY = 86_400_000;
const PLAN_PERIOD = 30 * DAY;
const HOLD_PERIOD = 3 * 3_600_000;
const TEHRAN = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" });

type Purchase = { id: string; kind: "plan" | "hours"; hours: number; stars: number; created: number;
  charge: string | null; starts: number; expires: number; seconds: number; refunded: number };
type Hold = { id: string; kind: "bytes" | "seconds"; amount: number; day: string; created: number; until: number; state: string };
type Receipt = { id: string; kind: "plan" | "hours"; hours: number; amount: number; digest: string; status: string };
export type BillingAccount = { expires: number; bytes: number; seconds: number; exhausted: boolean };

export async function billingStore(request: Request, storage: DurableObjectStorage): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const body = await request.json() as { op: string; id?: string; kind?: string; hours?: number; stars?: number;
    amount?: number; charge?: string };
  const sql = storage.sql;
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
  const usage = () => sql.exec<{ committed: number; used: number }>(
    `SELECT COALESCE(SUM(amount),0) AS committed,
            COALESCE(SUM(CASE WHEN state='used' THEN amount ELSE 0 END),0) AS used
     FROM billing_holds WHERE day=? AND kind='bytes' AND (state='used' OR (state='held' AND until>?))`, day, now).one();
  const account = (): BillingAccount => {
    const { committed, used } = usage();
    return { expires: enabled(), bytes: Math.max(0, DAILY_DOWNLOAD_BYTES - committed),
      seconds: grants().reduce((sum, grant) => sum + grant.seconds, 0), exhausted: used >= DAILY_DOWNLOAD_BYTES };
  };
  const id = body.id || "";
  const validId = /^[a-f0-9]{32}$/.test(id);
  const validCharge = typeof body.charge === "string" && body.charge.length > 0 && body.charge.length <= 256;
  const grant = (orderId: string, kind: "plan" | "hours", hours: number, charge: string) => {
    const starts = kind === "plan" ? Math.max(now, planEnd(Number.MAX_SAFE_INTEGER)) : now;
    sql.exec("UPDATE billing_purchases SET charge=?,starts=?,expires=?,seconds=? WHERE id=?",
      charge, starts, kind === "plan" ? starts + PLAN_PERIOD : 0, hours * 3600, orderId);
  };
  // Receipts already delivered to the owner must still reconcile after checkout closes.
  if ((body.op === "toman-approve" || body.op === "toman-reject") && validId) {
    const exists = sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='toman_receipts'").toArray().length > 0;
    if (!exists) return Response.json({ ok: false });
    return Response.json(storage.transactionSync(() => {
      const receipt = sql.exec<Receipt>("SELECT * FROM toman_receipts WHERE id=?", id).toArray()[0];
      if (!receipt || !["pending", "delivery_failed"].includes(receipt.status)) return { ok: false };
      const approved = body.op === "toman-approve";
      if (approved) {
        sql.exec("INSERT INTO billing_purchases(id,kind,hours,stars,created) VALUES (?,?,?,0,?)", id, receipt.kind, receipt.hours, now);
        grant(id, receipt.kind, receipt.hours, "toman:" + id);
      }
      sql.exec("UPDATE toman_receipts SET status=? WHERE id=?", approved ? "approved" : "rejected", id);
      return { ok: true };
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
      if (body.kind === "bytes" ? amount > DAILY_DOWNLOAD_BYTES - usage().committed :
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
      const amount = hold.kind === "bytes" && Number.isSafeInteger(body.amount) && body.amount! > 0
        ? Math.min(body.amount!, hold.amount) : hold.amount;
      sql.exec("UPDATE billing_holds SET state=?, amount=? WHERE id=?", body.op === "use" ? "used" : "released", amount, id);
      if (body.op === "use" && hold.kind === "bytes" && hold.day === day && enabled() <= now) {
        const { used } = usage();
        return { ok: true, changed: true, exhausted: used >= DAILY_DOWNLOAD_BYTES && used - amount < DAILY_DOWNLOAD_BYTES };
      }
      return { ok: true, changed: true, seconds: account().seconds };
    }
    return { ok: false };
  }));
}
