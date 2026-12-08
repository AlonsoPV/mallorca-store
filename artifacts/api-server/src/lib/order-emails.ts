import {
  emailFromAddress,
  emailReplyTo,
  resolveMailbox,
  sendReceiptEmail,
  smtpConfigured,
} from "../../order-email-transport.mjs";
import {
  getMailboxCatalog,
  loadStoredMailboxes,
  mailboxSendConfig,
  resolveBranchNoticeRecipients,
} from "./mailboxes";
import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  db,
  pool,
  orderEmailJobsTable,
  orderItemsTable,
  branchUserAssignmentsTable,
  usersTable,
} from "@workspace/db";
import {
  receiptSnapshot,
  selectBranchEmail,
} from "../../../../lib/purchase-result.mjs";
import { buildOrderEmail } from "../../order-receipt.mjs";
import { logger } from "./logger";
import { pgCode } from "./pg-code";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export const ORDER_EMAIL_WORKER_INTERVAL_MS = 2 * 60_000;

export async function emailConfigured() {
  const origin = process.env.PUBLIC_APP_URL;
  if (!origin || !/^https?:\/\//.test(origin)) return false;
  try {
    const catalog = await getMailboxCatalog();
    // Full suite (pedidos+sucursal+contacto) or at least system/customer for receipts.
    if (catalog.ready || catalog.customerReady) return true;
  } catch {
    // Mailboxes table may be missing before the migration.
  }
  return Boolean(
    resolveMailbox("system") ||
      resolveMailbox("customer") ||
      ((smtpConfigured() || process.env.RESEND_API_KEY) &&
        emailFromAddress("customer") &&
        emailFromAddress("branch") &&
        emailReplyTo("customer")),
  );
}
async function branchRecipient(connection: Tx | typeof db, branchId: number) {
  const assignments = await connection
    .select({
      email: usersTable.email,
      userId: usersTable.id,
      active: branchUserAssignmentsTable.active,
      isPrimary: branchUserAssignmentsTable.isPrimary,
      role: branchUserAssignmentsTable.role,
    })
    .from(branchUserAssignmentsTable)
    .innerJoin(usersTable, eq(usersTable.id, branchUserAssignmentsTable.userId))
    .where(
      and(
        eq(branchUserAssignmentsTable.branchId, branchId),
        eq(branchUserAssignmentsTable.active, true),
      ),
    );
  return selectBranchEmail(assignments);
}
export async function enqueueOrderEmails(tx: Tx, order: any, branch: any) {
  try {
    const items = await tx
      .select()
      .from(orderItemsTable)
      .where(eq(orderItemsTable.orderId, order.id));
    const receipt = receiptSnapshot({ ...order, items }, branch);
    const responsible = await branchRecipient(tx, order.branchId);
    const storedMailboxes = await loadStoredMailboxes();
    const branchRecipients = resolveBranchNoticeRecipients(storedMailboxes, responsible);
    const jobs: Array<{
      id: string;
      orderId: string;
      audience: string;
      recipient: string;
      payload: Record<string, unknown>;
    }> = [
      {
        id: crypto.randomUUID(),
        orderId: order.id,
        audience: "customer",
        recipient: order.customerEmail.trim().toLowerCase(),
        payload: {
          receipt,
          guestAccessToken: order.guestAccessToken,
          branchId: order.branchId,
        },
      },
    ];
    if (branchRecipients.length > 0) {
      jobs.push({
        id: crypto.randomUUID(),
        orderId: order.id,
        audience: "branch",
        recipient: branchRecipients.join(","),
        payload: {
          receipt,
          branchId: order.branchId,
          recipients: branchRecipients,
        },
      });
    } else {
      logger.warn(
        {
          event: "order_email_branch_recipients_missing",
          orderId: order?.id,
          branchId: order?.branchId,
        },
        "No branch notice recipients configured (responsible/general)",
      );
    }
    await tx.insert(orderEmailJobsTable).values(jobs).onConflictDoNothing();
  } catch (error) {
    logger.warn(
      {
        event: "order_email_enqueue_failed",
        orderId: order?.id,
        pgCode: pgCode(error),
        message: error instanceof Error ? error.message.slice(0, 200) : undefined,
      },
      "order email enqueue failed",
    );
  }
}
export async function orderEmailStatus(orderId: string) {
  const jobs = await db
    .select({
      audience: orderEmailJobsTable.audience,
      status: orderEmailJobsTable.status,
      sentAt: orderEmailJobsTable.sentAt,
      recipient: orderEmailJobsTable.recipient,
    })
    .from(orderEmailJobsTable)
    .where(eq(orderEmailJobsTable.orderId, orderId));
  let customerReady = false;
  let branchReady = false;
  try {
    const catalog = await getMailboxCatalog();
    customerReady = Boolean(catalog.ready || catalog.customerReady);
    branchReady = Boolean(catalog.ready || catalog.branchReady);
  } catch {
    customerReady = await emailConfigured();
    branchReady = customerReady && smtpConfigured();
  }
  if (!customerReady) {
    customerReady = Boolean(resolveMailbox("system") || resolveMailbox("customer"));
  }
  if (!branchReady) {
    branchReady = Boolean(resolveMailbox("branch"));
  }
  const status = (audience: string) => {
    const job = jobs.find((j) => j.audience === audience);
    if (!job) return { status: "not_scheduled", sentAt: null };
    const audienceReady = audience === "branch" ? branchReady : customerReady;
    return {
      status:
        job.status === "sent"
          ? "sent"
          : job.status === "failed"
            ? "failed"
            : !job.recipient
              ? "missing_recipient"
              : !audienceReady
                ? "not_configured"
                : "pending",
      sentAt: job.sentAt,
    };
  };
  return { customer: status("customer"), branch: status("branch") };
}
let running = false;
export async function processOrderEmails() {
  if (running || !(await emailConfigured())) return;
  running = true;
  try {
    // Do not keep retrying uncertain sends after a day; Hostinger SMTP does not dedupe.
    await pool.query(
      `UPDATE order_email_jobs SET status = 'failed', last_error = 'REVIEW_UNCERTAIN_SEND'
       WHERE (status = 'sending' AND attempts >= 6 AND next_attempt_at <= now())
          OR (status IN ('pending', 'sending') AND attempts > 0 AND first_attempt_at < now() - interval '23 hours')`,
    );
    for (let count = 0; count < 10; count++) {
      const { rows } =
        await pool.query(`UPDATE order_email_jobs SET status = 'sending', next_attempt_at = now() + interval '2 minutes'
        WHERE id = (SELECT id FROM order_email_jobs WHERE status IN ('pending', 'sending') AND next_attempt_at <= now() AND attempts < 6 ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`);
      const job = rows[0];
      if (!job) break;
      let attempted = false;
      try {
        let recipients: string[] = [];
        if (Array.isArray(job.payload?.recipients)) {
          recipients = job.payload.recipients
            .map((value: unknown) => String(value || "").trim().toLowerCase())
            .filter(Boolean);
        } else if (job.recipient) {
          recipients = String(job.recipient)
            .split(",")
            .map((value: string) => value.trim().toLowerCase())
            .filter(Boolean);
        }
        if (!recipients.length && job.audience === "branch") {
          const responsible = await branchRecipient(db, job.payload.branchId);
          const storedForRouting = await loadStoredMailboxes();
          recipients = resolveBranchNoticeRecipients(storedForRouting, responsible);
        }
        if (!recipients.length) {
          await pool.query(
            "UPDATE order_email_jobs SET status = 'pending', last_error = 'BRANCH_RECIPIENTS_MISSING', next_attempt_at = now() + interval '10 minutes' WHERE id = $1",
            [job.id],
          );
          continue;
        }
        const recipient = recipients.join(",");
        let payload = job.send_payload;
        const storedMailboxes = await loadStoredMailboxes();
        const mailbox = mailboxSendConfig(job.audience, storedMailboxes);
        if (!payload) {
          const origin = process.env.PUBLIC_APP_URL!.replace(/\/$/, "");
          const orderUrl =
            job.audience === "branch"
              ? `${origin}/admin/pedidos/${encodeURIComponent(job.order_id)}`
              : `${origin}/pedido/${encodeURIComponent(job.order_id)}/${encodeURIComponent(job.payload.guestAccessToken)}`;
          const replyTo = mailbox?.replyTo || emailReplyTo(job.audience);
          payload = {
            from: mailbox?.from || emailFromAddress(job.audience),
            to: recipients,
            ...(replyTo ? { reply_to: replyTo } : {}),
            ...(await buildOrderEmail(
              job.payload.receipt,
              job.audience,
              orderUrl,
            )),
          };
          await pool.query(
            "UPDATE order_email_jobs SET recipient = $2, send_payload = $3 WHERE id = $1",
            [job.id, recipient, JSON.stringify(payload)],
          );
        }
        await pool.query(
          "UPDATE order_email_jobs SET attempts = attempts + 1, first_attempt_at = coalesce(first_attempt_at, now()) WHERE id = $1",
          [job.id],
        );
        attempted = true;
        const providerId = await sendReceiptEmail(payload, job.id, {
          apiKey: process.env.RESEND_API_KEY,
          env: process.env,
          audience: job.audience,
          mailbox,
        });
        await pool.query(
          "UPDATE order_email_jobs SET status = 'sent', sent_at = now(), provider_id = $2, last_error = NULL WHERE id = $1",
          [job.id, providerId],
        );
      } catch (error) {
        const attempts = job.attempts + (attempted ? 1 : 0);
        const code =
          error instanceof Error && error.message.startsWith("EMAIL_PROVIDER_")
            ? error.message
            : "EMAIL_SEND_FAILED";
        await pool.query(
          "UPDATE order_email_jobs SET status = $2, last_error = $3, next_attempt_at = now() + ($4 * interval '1 second') WHERE id = $1",
          [
            job.id,
            attempts >= 6 ? "failed" : "pending",
            code,
            Math.min(1800, 30 * 2 ** attempts),
          ],
        );
        logger.warn(
          { jobId: job.id, orderId: job.order_id, code },
          "Order receipt email pending retry",
        );
      }
    }
  } catch (error) {
    logger.error({ error }, "Order email worker failed");
  } finally {
    running = false;
  }
}
export function startOrderEmailWorker() {
  void processOrderEmails();
  const timer = setInterval(() => void processOrderEmails(), ORDER_EMAIL_WORKER_INTERVAL_MS);
  timer.unref();
  return timer;
}
