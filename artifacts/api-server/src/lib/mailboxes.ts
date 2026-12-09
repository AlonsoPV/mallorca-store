import { eq } from "drizzle-orm";
import { db, mailboxesTable, pool } from "@workspace/db";
import {
  catalogMailboxes,
  DEV_SYSTEM_DISPLAY_NAME,
  DEV_SYSTEM_EMAIL,
  formatMailboxFrom,
  parseFromDisplayName,
  type MailboxCatalog,
  type MailboxRole,
  type MailboxUpdateInput,
} from "../../mailbox-config.mjs";
import {
  emailFromAddress,
  emailReplyTo,
  extractEmailAddress,
  mailboxAuth,
  resolveMailbox,
} from "../../order-email-transport.mjs";
import { decryptSecret, encryptSecret } from "./payments/secrets";
import { logger } from "./logger";
import { pgCode } from "./pg-code";

const MAILBOXES_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS mailboxes (
  role text PRIMARY KEY,
  address text NOT NULL DEFAULT '',
  display_name text,
  smtp_user text,
  password_encrypted text,
  smtp_host text NOT NULL DEFAULT 'smtp.hostinger.com',
  smtp_port integer NOT NULL DEFAULT 465,
  smtp_secure boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  recipient_address text,
  include_branch_responsible boolean NOT NULL DEFAULT true,
  notify_general_email boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`;

const MAILBOXES_COLUMNS_SQL = `
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS recipient_address text;
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS include_branch_responsible boolean NOT NULL DEFAULT true;
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS notify_general_email boolean NOT NULL DEFAULT true;
`;

function isMissingMailboxesTable(error: unknown) {
  return pgCode(error) === "42P01" || (error instanceof Error && /mailboxes/i.test(error.message));
}

async function ensureMailboxesTable() {
  await pool.query(MAILBOXES_TABLE_SQL);
  await pool.query(MAILBOXES_COLUMNS_SQL);
}

export type StoredMailbox = typeof mailboxesTable.$inferSelect;

export type MailboxSendConfig = {
  from: string;
  user: string;
  pass: string;
  host: string;
  port: number;
  secure: boolean;
  replyTo?: string;
};

function envMailboxSeeds(env: NodeJS.ProcessEnv = process.env) {
  const customerFrom = emailFromAddress("customer", env);
  const branchFrom = emailFromAddress("branch", env);
  const contactFrom = emailReplyTo("customer", env);
  const systemFrom = emailFromAddress("system", env);
  const customerAuth = mailboxAuth("customer", env);
  const branchAuth = mailboxAuth("branch", env);
  const systemAuth = mailboxAuth("system", env);
  return [
    {
      role: "system" as const,
      address:
        extractEmailAddress(systemFrom) || systemAuth.user || DEV_SYSTEM_EMAIL,
      displayName: parseFromDisplayName(systemFrom) || DEV_SYSTEM_DISPLAY_NAME,
      smtpUser: systemAuth.user || DEV_SYSTEM_EMAIL,
      passwordConfigured: Boolean(systemAuth.pass),
    },
    {
      role: "customer" as const,
      address: extractEmailAddress(customerFrom) || customerAuth.user,
      displayName: parseFromDisplayName(customerFrom),
      smtpUser: customerAuth.user,
      passwordConfigured: Boolean(customerAuth.pass),
    },
    {
      role: "branch" as const,
      address: extractEmailAddress(branchFrom) || branchAuth.user,
      displayName: parseFromDisplayName(branchFrom),
      smtpUser: branchAuth.user,
      passwordConfigured: Boolean(branchAuth.pass),
      recipientAddress: extractEmailAddress(env.BRANCH_GENERAL_EMAIL),
      includeBranchResponsible: true,
      notifyGeneralEmail: true,
    },
    {
      role: "stock" as const,
      address: extractEmailAddress(branchFrom) || branchAuth.user,
      displayName: parseFromDisplayName(branchFrom) || "Alertas de stock",
      smtpUser: branchAuth.user,
      passwordConfigured: Boolean(branchAuth.pass),
      recipientAddress:
        extractEmailAddress(env.STOCK_GENERAL_EMAIL) ||
        extractEmailAddress(env.BRANCH_GENERAL_EMAIL),
      includeBranchResponsible: true,
      notifyGeneralEmail: true,
    },
    {
      role: "contact" as const,
      address: extractEmailAddress(contactFrom),
      displayName: parseFromDisplayName(contactFrom),
      passwordConfigured: false,
    },
  ];
}

export async function loadStoredMailboxes(): Promise<StoredMailbox[]> {
  try {
    await ensureMailboxesTable();
    return await db.select().from(mailboxesTable);
  } catch (error) {
    if (!isMissingMailboxesTable(error)) {
      logger.warn({ error }, "Mailboxes table is unavailable");
      return [];
    }
    try {
      await ensureMailboxesTable();
      return await db.select().from(mailboxesTable);
    } catch (ensureError) {
      logger.warn({ error: ensureError }, "Could not create mailboxes table");
      return [];
    }
  }
}

export async function getMailboxCatalog(
  env: NodeJS.ProcessEnv = process.env,
): Promise<MailboxCatalog> {
  return catalogMailboxes(await loadStoredMailboxes(), envMailboxSeeds(env));
}

function roleForAudience(audience: string): MailboxRole {
  if (audience === "branch") return "branch";
  if (audience === "stock") return "stock";
  if (audience === "system") return "system";
  if (audience === "contact") return "contact";
  return "customer";
}

function sendConfigFromRow(
  row: StoredMailbox | undefined,
  contact: StoredMailbox | undefined,
): MailboxSendConfig | null {
  const pass = decryptSecret(row?.passwordEncrypted);
  const address = extractEmailAddress(row?.address);
  if (!row || row.enabled === false || !address || !pass) return null;
  const replyToAddress = extractEmailAddress(contact?.address);
  return {
    from: formatMailboxFrom(row.address, row.displayName),
    user: String(row.smtpUser || address).trim(),
    pass,
    host: String(row.smtpHost || "smtp.hostinger.com").trim() || "smtp.hostinger.com",
    port: row.smtpPort > 0 ? row.smtpPort : 465,
    secure: row.smtpSecure !== false,
    replyTo: replyToAddress
      ? formatMailboxFrom(contact?.address, contact?.displayName)
      : undefined,
  };
}

export function mailboxSendConfig(
  audience: string,
  rows: StoredMailbox[],
): MailboxSendConfig | null {
  const role = roleForAudience(audience);
  const contact = rows.find((item) => item.role === "contact");
  const primary = sendConfigFromRow(
    rows.find((item) => item.role === role),
    contact,
  );
  if (primary) return primary;
  // Comprobantes al cliente: si aún no hay buzón "pedidos", usar sistema.
  if (role === "customer") {
    return sendConfigFromRow(
      rows.find((item) => item.role === "system"),
      contact,
    );
  }
  // Alertas de stock: reutilizar SMTP de avisos a sucursal o sistema si el buzón stock no tiene clave.
  if (role === "stock") {
    return (
      sendConfigFromRow(
        rows.find((item) => item.role === "branch"),
        contact,
      ) ||
      sendConfigFromRow(
        rows.find((item) => item.role === "system"),
        contact,
      )
    );
  }
  return null;
}

/** Prefer app mailbox `system` (mallorcasistema@…), then env Hostinger, then pedidos. */
export function resolvePasswordResetMailbox(
  rows: StoredMailbox[],
  env: NodeJS.ProcessEnv = process.env,
): MailboxSendConfig | null {
  return (
    mailboxSendConfig("system", rows) ||
    (() => {
      const resolved = resolveMailbox("system", env);
      if (!resolved) return null;
      return {
        from: resolved.from,
        user: resolved.user,
        pass: resolved.pass,
        host: String(env.SMTP_HOST || "smtp.hostinger.com").trim() || "smtp.hostinger.com",
        port: Number(env.SMTP_PORT || 465) || 465,
        secure: env.SMTP_SECURE == null
          ? true
          : !["0", "false", "no"].includes(String(env.SMTP_SECURE).toLowerCase()),
        replyTo: resolved.replyTo,
      };
    })() ||
    mailboxSendConfig("customer", rows)
  );
}

async function writeMailbox(role: MailboxRole, input: MailboxUpdateInput) {
  const [existing] = await db
    .select()
    .from(mailboxesTable)
    .where(eq(mailboxesTable.role, role));
  const passwordEncrypted = input.password
    ? encryptSecret(input.password)
    : existing?.passwordEncrypted ?? null;
  // Branch: never replace a saved correo general with blank on SMTP-only saves.
  const nextRecipient =
    input.recipientAddress !== undefined ? input.recipientAddress : undefined;
  const recipientAddress =
    nextRecipient === undefined
      ? existing?.recipientAddress ?? null
      : extractEmailAddress(nextRecipient) ||
        (role === "branch" || role === "stock"
          ? existing?.recipientAddress ?? null
          : nextRecipient);
  const includeBranchResponsible =
    input.includeBranchResponsible !== undefined
      ? input.includeBranchResponsible
      : existing?.includeBranchResponsible ?? true;
  const notifyGeneralEmail =
    input.notifyGeneralEmail !== undefined
      ? input.notifyGeneralEmail
      : existing?.notifyGeneralEmail ?? true;

  await db
    .insert(mailboxesTable)
    .values({
      role,
      address: input.address,
      displayName: input.displayName || null,
      smtpUser: input.smtpUser || input.address,
      passwordEncrypted,
      smtpHost: input.smtpHost,
      smtpPort: input.smtpPort,
      smtpSecure: input.smtpSecure,
      enabled: true,
      recipientAddress,
      includeBranchResponsible,
      notifyGeneralEmail,
    })
    .onConflictDoUpdate({
      target: mailboxesTable.role,
      set: {
        address: input.address,
        displayName: input.displayName || null,
        smtpUser: input.smtpUser || input.address,
        passwordEncrypted,
        smtpHost: input.smtpHost,
        smtpPort: input.smtpPort,
        smtpSecure: input.smtpSecure,
        enabled: true,
        recipientAddress,
        includeBranchResponsible,
        notifyGeneralEmail,
        updatedAt: new Date(),
      },
    });
}

export function resolveCareersRecipient(
  rows: StoredMailbox[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const careers = rows.find((item) => item.role === "careers" && item.enabled);
  const careersRecipient =
    extractEmailAddress(careers?.recipientAddress) ||
    extractEmailAddress(careers?.address);
  if (careersRecipient) return careersRecipient;
  const envAddr = extractEmailAddress(env.CAREERS_EMAIL);
  if (envAddr) return envAddr;
  const contact = rows.find((item) => item.role === "contact" && item.enabled);
  const contactAddr = extractEmailAddress(contact?.address);
  if (contactAddr) return contactAddr;
  return "atencionaclientes@pasteleria-mallorca.mx";
}

function resolveRoutingNoticeRecipients(
  rows: StoredMailbox[],
  role: "branch" | "stock",
  responsibleEmail: string | null | undefined,
  envGeneralKey: "BRANCH_GENERAL_EMAIL" | "STOCK_GENERAL_EMAIL",
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const box = rows.find((item) => item.role === role && item.enabled !== false);
  const includeResponsible = box?.includeBranchResponsible !== false;
  const notifyGeneral = box?.notifyGeneralEmail !== false;
  const general =
    extractEmailAddress(box?.recipientAddress) ||
    extractEmailAddress(env[envGeneralKey]) ||
    (role === "stock" ? extractEmailAddress(env.BRANCH_GENERAL_EMAIL) : null);
  const recipients = new Set<string>();
  if (includeResponsible) {
    const responsible = extractEmailAddress(responsibleEmail);
    if (responsible) recipients.add(responsible.toLowerCase());
  }
  if (notifyGeneral && general) {
    recipients.add(general.toLowerCase());
  }
  return [...recipients];
}

export function resolveBranchNoticeRecipients(
  rows: StoredMailbox[],
  responsibleEmail: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return resolveRoutingNoticeRecipients(
    rows,
    "branch",
    responsibleEmail,
    "BRANCH_GENERAL_EMAIL",
    env,
  );
}

export function resolveStockAlertRecipients(
  rows: StoredMailbox[],
  responsibleEmail: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return resolveRoutingNoticeRecipients(
    rows,
    "stock",
    responsibleEmail,
    "STOCK_GENERAL_EMAIL",
    env,
  );
}

export async function upsertMailbox(
  role: MailboxRole,
  input: MailboxUpdateInput,
): Promise<MailboxCatalog> {
  try {
    await ensureMailboxesTable();
    await writeMailbox(role, input);
  } catch (error) {
    if (!isMissingMailboxesTable(error)) throw error;
    await ensureMailboxesTable();
    await writeMailbox(role, input);
  }
  return getMailboxCatalog();
}
