import { mailConfiguration } from "./smtp-core.mjs";
import { Denied } from "./store.mjs";
import { now } from "./crypto.mjs";

const hasEmail = "email IS NOT NULL AND email<>''";
const prefix = "/admin/bulk-mail";
const json = (value, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

export async function bulkMailRoute(
  request,
  store,
  env,
  user,
  readBody,
  send,
  ctx,
) {
  if (user.role !== "admin" || user.must_change)
    throw new Denied(403, "需要管理员权限");
  const url = new URL(request.url);
  if (url.pathname === prefix + "/recipients" && request.method === "GET") {
    const cursor = Number(url.searchParams.get("after") ?? 0);
    const query = (url.searchParams.get("q") ?? "").trim();
    if (!Number.isSafeInteger(cursor) || cursor < 0 || query.length > 120)
      throw new Denied(422, "收件人筛选无效");
    const items = await store.all(
      "SELECT id,display_name,email,enabled,coalesce(email_verified_at>0,0) verified FROM users WHERE " +
        hasEmail +
        " AND id>? AND (instr(lower(email),lower(?))>0 OR instr(display_name,?)>0) ORDER BY id LIMIT 31",
      cursor,
      query,
      query,
    );
    const counts = await store.first(
      "SELECT count(*) total,count(CASE WHEN email_verified_at>0 THEN 1 END) verified_total FROM users WHERE " +
        hasEmail,
    );
    return json({
      items: items.slice(0, 30),
      next: items.length > 30 ? items[29].id : null,
      ...counts,
    });
  }
  if (url.pathname !== prefix) throw new Denied(404, "邮件接口不存在");
  if (request.method === "GET") {
    const items = await store.all(
      "SELECT c.id,c.subject,c.created,count(r.user_id) total," +
        "sum(r.status='pending' OR r.status='sending') pending,sum(r.status='accepted') accepted," +
        "sum(r.status='failed') failed,sum(r.status='unknown') unknown,sum(r.status='skipped') skipped " +
        "FROM (SELECT id,subject,created FROM mail_campaigns ORDER BY created DESC,id DESC LIMIT 30) c " +
        "JOIN mail_campaign_recipients r ON r.campaign_id=c.id GROUP BY c.id ORDER BY c.created DESC,c.id DESC",
    );
    return json({ items, configured: Boolean(mailConfiguration(env)) });
  }
  if (request.method !== "POST") throw new Denied(405, "不支持的请求方法");
  const data = await readBody(request);
  const { id, subject, body, audience, user_ids: ids } = data ?? {};
  if (
    typeof id !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
    typeof subject !== "string" ||
    !subject.trim() ||
    [...subject].length > 120 ||
    /[\u0000-\u001f\u007f]/.test(subject) ||
    typeof body !== "string" ||
    !body.trim() ||
    [...body].length > 8000 ||
    !["all", "verified", "users"].includes(audience) ||
    !Array.isArray(ids) ||
    (audience !== "users"
      ? ids.length !== 0
      : !ids.length ||
        ids.length > 1000 ||
        new Set(ids).size !== ids.length ||
        ids.some((n) => !Number.isSafeInteger(n) || n < 1))
  )
    throw new Denied(422, "邮件内容或收件范围无效");
  const existing = await store.first(
    "SELECT actor FROM mail_campaigns WHERE id=?",
    id,
  );
  if (existing) {
    if (existing.actor !== user.id) throw new Denied(409, "邮件任务已存在");
    return json({ id }, 202);
  }
  if (!mailConfiguration(env)) throw new Denied(503, "邮件发送尚未配置");
  const where =
    hasEmail +
    (audience === "verified" ? " AND email_verified_at>0" : "") +
    (audience === "users" ? " AND id IN (SELECT value FROM json_each(?))" : "");
  const args = audience === "users" ? [JSON.stringify(ids)] : [];
  const created = now();
  const results = await store.db.batch([
    store.stmt(
      "INSERT INTO mail_campaigns(id,actor,subject,body,created) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE " +
        where +
        ")",
      id,
      user.id,
      subject.trim(),
      body.trim(),
      created,
      ...args,
    ),
    store.stmt(
      "INSERT INTO mail_campaign_recipients(campaign_id,user_id,email_verified_at,queued_email) SELECT ?,id,coalesce(email_verified_at,0),email FROM users WHERE " +
        where,
      id,
      ...args,
    ),
    store.stmt(
      "INSERT INTO audit(actor,action,target,ts) SELECT ?,'queue_bulk_mail',?,? WHERE EXISTS (SELECT 1 FROM mail_campaigns WHERE id=?)",
      user.id,
      id,
      created,
      id,
    ),
  ]);
  if (!results[0].meta.changes) throw new Denied(422, "没有符合条件的收件人");
  ctx.waitUntil(deliverBulkMail(store, env, send));
  return json({ id, total: results[1].meta.changes }, 202);
}

export async function deliverBulkMail(store, env, send) {
  const config = mailConfiguration(env);
  if (!config) return;
  const ts = now();
  await store.run(
    "UPDATE mail_campaign_recipients SET status='unknown',queued_email=NULL WHERE status='sending' AND claimed_at<?",
    ts - 120,
  );
  const claimed = await store.all(
    "UPDATE mail_campaign_recipients SET status='sending',claimed_at=? WHERE (campaign_id,user_id) IN (" +
      "SELECT campaign_id,user_id FROM mail_campaign_recipients WHERE status='pending' ORDER BY campaign_id,user_id LIMIT 5)" +
      " AND status='pending' RETURNING campaign_id,user_id",
    ts,
  );
  await Promise.all(
    claimed.map(async (row) => {
      const target = await store.first(
        "SELECT u.email,c.subject,c.body FROM mail_campaign_recipients r " +
          "JOIN users u ON u.id=r.user_id JOIN mail_campaigns c ON c.id=r.campaign_id " +
          "WHERE r.campaign_id=? AND r.user_id=? AND r.status='sending' AND " +
          "((r.queued_email IS NOT NULL AND u.email=r.queued_email COLLATE BINARY) OR " +
          "(r.queued_email IS NULL AND u.enabled=1 AND u.email IS NOT NULL AND u.email_verified_at=r.email_verified_at))",
        row.campaign_id,
        row.user_id,
      );
      let status = "skipped";
      if (target) {
        try {
          await send(config, target.email, target.subject, target.body);
          status = "accepted";
        } catch (error) {
          status = [
            "smtp_rejected",
            "smtp_auth_failed",
            "invalid_recipient",
          ].includes(error?.message)
            ? "failed"
            : "unknown";
        }
      }
      await store.run(
        "UPDATE mail_campaign_recipients SET status=?,queued_email=NULL WHERE campaign_id=? AND user_id=? AND status='sending'",
        status,
        row.campaign_id,
        row.user_id,
      );
    }),
  );
}
