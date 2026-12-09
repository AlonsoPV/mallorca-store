import { sendReceiptEmail } from "../../order-email-transport.mjs";
import { stockAlertReady } from "../../mailbox-config.mjs";
import { buildStockAlertEmail } from "../../stock-alert-email.mjs";
import { logger } from "./logger";
import {
  getMailboxCatalog,
  loadStoredMailboxes,
  mailboxSendConfig,
  resolveStockAlertRecipients,
} from "./mailboxes";

export { buildStockAlertEmail };

/** Fire-and-forget email for stock alerts using the `stock` mailbox routing. */
export async function notifyStockAlertByEmail(input: {
  alertId: number;
  branchId: number;
  branchName: string;
  productName: string;
  alertType: string;
  message: string;
  availableStock?: number | null;
  responsibleEmail?: string | null;
}): Promise<{ sent: boolean; recipients: string[] }> {
  try {
    const rows = await loadStoredMailboxes();
    const catalog = await getMailboxCatalog();
    if (!catalog.stockReady && !stockAlertReady(catalog.mailboxes)) {
      return { sent: false, recipients: [] };
    }
    const recipients = resolveStockAlertRecipients(rows, input.responsibleEmail);
    if (!recipients.length) {
      logger.warn(
        { event: "stock_alert_recipients_missing", alertId: input.alertId, branchId: input.branchId },
        "No stock alert recipients configured",
      );
      return { sent: false, recipients: [] };
    }
    const mailbox = mailboxSendConfig("stock", rows);
    if (!mailbox) {
      logger.warn(
        { event: "stock_alert_mailbox_missing", alertId: input.alertId },
        "Stock alert mailbox SMTP not configured",
      );
      return { sent: false, recipients };
    }
    const origin = String(process.env.PUBLIC_APP_URL || "https://pasteleria-mallorca.mx").replace(
      /\/$/,
      "",
    );
    const alertUrl = `${origin}/admin/alertas?branchId=${input.branchId}`;
    const content = buildStockAlertEmail({
      branchName: input.branchName,
      productName: input.productName,
      alertType: input.alertType,
      message: input.message,
      availableStock: input.availableStock,
      alertUrl,
    });
    const payload = {
      from: mailbox.from,
      to: recipients,
      ...(mailbox.replyTo ? { reply_to: mailbox.replyTo } : {}),
      ...content,
    };
    await sendReceiptEmail(payload, `stock-alert/${input.alertId}`, {
      audience: "stock",
      mailbox,
      env: process.env,
    });
    return { sent: true, recipients };
  } catch (error) {
    logger.warn(
      {
        event: "stock_alert_email_failed",
        alertId: input.alertId,
        message: error instanceof Error ? error.message.slice(0, 200) : undefined,
      },
      "stock alert email failed",
    );
    return { sent: false, recipients: [] };
  }
}
