import { extractEmailAddress } from "./order-email-transport.mjs";

export const MAILBOX_ROLES = ["system", "customer", "branch", "stock", "contact", "careers"];
export const DEFAULT_SMTP_HOST = "smtp.hostinger.com";
export const DEFAULT_SMTP_PORT = 465;
/** Correo de desarrollo / sistema de la tienda (Hostinger). */
export const DEV_SYSTEM_EMAIL = "mallorcasistema@emotionsites.com";
export const DEV_SYSTEM_DISPLAY_NAME = "Mallorca Sistema";

/** Roles with responsible + general recipient routing (branch notices / stock alerts). */
export function isBranchStyleRoutingRole(role) {
  return role === "branch" || role === "stock";
}

export function isMailboxRole(value) {
  return MAILBOX_ROLES.includes(String(value || ""));
}

export function recipientModeForRole(role) {
  if (role === "customer") return "customer_order";
  if (role === "branch") return "branch_notice";
  if (role === "stock") return "stock_alert";
  if (role === "careers") return "manual";
  if (role === "contact") return "reply_to";
  return "sender_only";
}

export function formatMailboxFrom(address, displayName) {
  const addr = String(address || "").trim();
  const name = String(displayName || "").trim();
  if (!addr) return "";
  return name ? `${name} <${addr}>` : addr;
}

export function parseFromDisplayName(value) {
  const raw = String(value || "").trim();
  const angled = /^(.*?)\s*<[^>]+>\s*$/.exec(raw);
  return angled ? angled[1].trim().replace(/^["']|["']$/g, "") : "";
}

export function mailboxConfigured(role, address, passwordConfigured) {
  if (!extractEmailAddress(address)) return false;
  if (role === "contact" || role === "careers") return true;
  return Boolean(passwordConfigured);
}

function boolOrDefault(value, fallback) {
  if (value == null) return fallback;
  return Boolean(value);
}

export function publicMailbox(row = {}) {
  const role = isMailboxRole(row.role) ? row.role : "customer";
  const address = String(row.address || "").trim();
  const passwordConfigured = Boolean(row.passwordEncrypted || row.passwordConfigured);
  const recipientAddress = String(
    row.recipientAddress ?? row.recipient_address ?? "",
  ).trim();
  const includeBranchResponsible = boolOrDefault(
    row.includeBranchResponsible ?? row.include_branch_responsible,
    true,
  );
  const notifyGeneralEmail = boolOrDefault(
    row.notifyGeneralEmail ?? row.notify_general_email,
    true,
  );
  return {
    role,
    address,
    displayName: String(row.displayName || "").trim(),
    smtpUser: String(row.smtpUser || address).trim(),
    smtpHost: String(row.smtpHost || DEFAULT_SMTP_HOST).trim() || DEFAULT_SMTP_HOST,
    smtpPort: Number(row.smtpPort) > 0 ? Number(row.smtpPort) : DEFAULT_SMTP_PORT,
    smtpSecure: row.smtpSecure !== false,
    passwordConfigured,
    configured: mailboxConfigured(role, address, passwordConfigured),
    recipientMode: recipientModeForRole(role),
    recipientAddress,
    includeBranchResponsible,
    notifyGeneralEmail,
  };
}

export function listPublicMailboxes(rows = []) {
  const byRole = Object.fromEntries(
    (Array.isArray(rows) ? rows : [])
      .filter((row) => isMailboxRole(row?.role))
      .map((row) => [row.role, row]),
  );
  const mailboxes = MAILBOX_ROLES.map((role) => publicMailbox(byRole[role] || { role }));
  return { ready: mailboxesReady(mailboxes), mailboxes };
}

export function mailboxesReady(mailboxes = []) {
  const byRole = Object.fromEntries(mailboxes.map((row) => [row.role, row]));
  const customer = byRole.customer;
  const branch = byRole.branch;
  const contact = byRole.contact;
  if (!customer?.configured || !branch?.configured || !contact?.configured) return false;
  return extractEmailAddress(customer.address) !== extractEmailAddress(branch.address);
}

/** Customer receipt can send with pedidos SMTP, or fall back to sistema. */
export function customerReceiptReady(mailboxes = []) {
  const byRole = Object.fromEntries(mailboxes.map((row) => [row.role, row]));
  return Boolean(byRole.customer?.configured || byRole.system?.configured);
}

export function branchNoticeReady(mailboxes = []) {
  return routingNoticeReady(mailboxes, "branch");
}

export function stockAlertReady(mailboxes = []) {
  const byRole = Object.fromEntries(mailboxes.map((row) => [row.role, row]));
  const stock = byRole.stock;
  if (!stock) return false;
  const hasGeneral =
    stock.notifyGeneralEmail !== false && Boolean(extractEmailAddress(stock.recipientAddress));
  const hasResponsible = stock.includeBranchResponsible !== false;
  if (!hasGeneral && !hasResponsible) return false;
  // Own SMTP, or reuse branch / system remitente.
  return Boolean(stock.configured || byRole.branch?.configured || byRole.system?.configured);
}

function routingNoticeReady(mailboxes = [], role = "branch") {
  const byRole = Object.fromEntries(mailboxes.map((row) => [row.role, row]));
  const box = byRole[role];
  if (!box?.configured) return false;
  const hasGeneral =
    box.notifyGeneralEmail !== false && Boolean(extractEmailAddress(box.recipientAddress));
  const hasResponsible = box.includeBranchResponsible !== false;
  return hasGeneral || hasResponsible;
}

export function catalogMailboxes(storedRows = [], envSeeds = []) {
  const stored = listPublicMailboxes(storedRows);
  const fromEnv = listPublicMailboxes(envSeeds);
  const byEnv = Object.fromEntries(fromEnv.mailboxes.map((row) => [row.role, row]));
  const mailboxes = stored.mailboxes.map((row) => {
    if (row.address || row.passwordConfigured || row.recipientAddress) {
      const envRow = byEnv[row.role];
      if (!envRow) return row;
      return {
        ...row,
        // Keep stored routing fields; fill empty SMTP or general recipient from env.
        address: row.address || envRow.address,
        displayName: row.displayName || envRow.displayName,
        smtpUser: row.smtpUser || envRow.smtpUser,
        smtpHost: row.smtpHost || envRow.smtpHost,
        smtpPort: row.smtpPort || envRow.smtpPort,
        passwordConfigured: row.passwordConfigured || envRow.passwordConfigured,
        recipientAddress: row.recipientAddress || envRow.recipientAddress,
        configured: mailboxConfigured(
          row.role,
          row.address || envRow.address,
          row.passwordConfigured || envRow.passwordConfigured,
        ),
      };
    }
    return byEnv[row.role] || row;
  });
  const appReady = mailboxesReady(stored.mailboxes);
  const ready = mailboxesReady(mailboxes);
  const customerReady = customerReceiptReady(mailboxes);
  return {
    ready,
    customerReady,
    branchReady: branchNoticeReady(mailboxes),
    stockReady: stockAlertReady(mailboxes),
    source: appReady ? "app" : ready ? "env" : customerReady ? "partial" : "none",
    mailboxes,
  };
}

export function parseMailboxUpdate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Invalid mailbox" };
  }
  const address = String(body.address || "").trim();
  // Careers / contact can be recipient-only; still require a valid address when provided.
  if (address && !extractEmailAddress(address)) return { ok: false, error: "Invalid address" };
  const smtpPortRaw = body.smtpPort == null || body.smtpPort === "" ? DEFAULT_SMTP_PORT : Number(body.smtpPort);
  if (!Number.isFinite(smtpPortRaw) || smtpPortRaw < 1 || smtpPortRaw > 65535) {
    return { ok: false, error: "Invalid SMTP port" };
  }
  const smtpHost = String(body.smtpHost || DEFAULT_SMTP_HOST).trim() || DEFAULT_SMTP_HOST;
  const smtpUser = String(body.smtpUser || address).trim() || address;
  const displayName = body.displayName == null ? "" : String(body.displayName).trim();
  const smtpSecure =
    body.smtpSecure == null ? smtpPortRaw === DEFAULT_SMTP_PORT : Boolean(body.smtpSecure);
  const password =
    typeof body.password === "string" && body.password.trim() ? body.password.trim() : null;
  // Omit routing fields unless the client sent them. An empty string must not wipe a
  // previously saved correo general when only the SMTP remitente was re-saved.
  let recipientAddress;
  if (Object.prototype.hasOwnProperty.call(body, "recipientAddress")) {
    const recipientRaw =
      body.recipientAddress == null ? "" : String(body.recipientAddress).trim();
    if (recipientRaw && !extractEmailAddress(recipientRaw)) {
      return { ok: false, error: "Invalid recipient address" };
    }
    recipientAddress = recipientRaw || null;
  }
  let includeBranchResponsible;
  if (Object.prototype.hasOwnProperty.call(body, "includeBranchResponsible")) {
    includeBranchResponsible = Boolean(body.includeBranchResponsible);
  }
  let notifyGeneralEmail;
  if (Object.prototype.hasOwnProperty.call(body, "notifyGeneralEmail")) {
    notifyGeneralEmail = Boolean(body.notifyGeneralEmail);
  }
  return {
    ok: true,
    data: {
      address,
      displayName,
      smtpUser,
      password,
      smtpHost,
      smtpPort: smtpPortRaw,
      smtpSecure,
      ...(recipientAddress !== undefined ? { recipientAddress } : {}),
      ...(includeBranchResponsible !== undefined ? { includeBranchResponsible } : {}),
      ...(notifyGeneralEmail !== undefined ? { notifyGeneralEmail } : {}),
    },
  };
}
