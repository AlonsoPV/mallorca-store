export const MAILBOX_ROLES: readonly [
  "system",
  "customer",
  "branch",
  "stock",
  "contact",
  "careers",
];
export const DEFAULT_SMTP_HOST: string;
export const DEFAULT_SMTP_PORT: number;
export const DEV_SYSTEM_EMAIL: string;
export const DEV_SYSTEM_DISPLAY_NAME: string;

export type MailboxRole = (typeof MAILBOX_ROLES)[number];
export type RecipientMode =
  | "customer_order"
  | "branch_notice"
  | "stock_alert"
  | "manual"
  | "reply_to"
  | "sender_only";

export type PublicMailbox = {
  role: MailboxRole;
  address: string;
  displayName: string;
  smtpUser: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  passwordConfigured: boolean;
  configured: boolean;
  recipientMode: RecipientMode;
  recipientAddress: string;
  includeBranchResponsible: boolean;
  notifyGeneralEmail: boolean;
};

export type MailboxCatalog = {
  ready: boolean;
  customerReady: boolean;
  branchReady: boolean;
  stockReady: boolean;
  source: "app" | "env" | "partial" | "none";
  mailboxes: PublicMailbox[];
};

export type MailboxUpdateInput = {
  address: string;
  displayName: string;
  smtpUser: string;
  password: string | null;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  recipientAddress?: string | null;
  includeBranchResponsible?: boolean;
  notifyGeneralEmail?: boolean;
};

export function isBranchStyleRoutingRole(role: unknown): boolean;
export function isMailboxRole(value: unknown): value is MailboxRole;
export function recipientModeForRole(role: string): RecipientMode;
export function formatMailboxFrom(address?: string | null, displayName?: string | null): string;
export function parseFromDisplayName(value?: string | null): string;
export function mailboxConfigured(
  role: string,
  address?: string | null,
  passwordConfigured?: boolean,
): boolean;
export function publicMailbox(row?: Record<string, unknown>): PublicMailbox;
export function listPublicMailboxes(rows?: unknown[]): {
  ready: boolean;
  mailboxes: PublicMailbox[];
};
export function mailboxesReady(mailboxes?: PublicMailbox[]): boolean;
export function customerReceiptReady(mailboxes?: PublicMailbox[]): boolean;
export function branchNoticeReady(mailboxes?: PublicMailbox[]): boolean;
export function stockAlertReady(mailboxes?: PublicMailbox[]): boolean;
export function catalogMailboxes(
  storedRows?: unknown[],
  envSeeds?: unknown[],
): MailboxCatalog;
export function parseMailboxUpdate(
  body: unknown,
): { ok: true; data: MailboxUpdateInput } | { ok: false; error: string };
