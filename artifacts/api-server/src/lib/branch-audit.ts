const FIELD_LABELS: Record<string, string> = {
  name: "Nombre",
  shortName: "Nombre corto",
  slug: "Slug",
  branchCode: "Código",
  status: "Estado",
  active: "Activa",
  featured: "Destacada",
  address: "Dirección",
  street: "Calle",
  externalNumber: "Número ext.",
  internalNumber: "Número int.",
  neighborhood: "Colonia",
  borough: "Alcaldía",
  city: "Ciudad",
  state: "Estado",
  postalCode: "C.P.",
  country: "País",
  phone: "Teléfono",
  secondaryPhone: "Tel. secundario",
  whatsapp: "WhatsApp",
  email: "Email",
  ordersEmail: "Email pedidos",
  reservationsEmail: "Email reservaciones",
  adminEmail: "Email admin",
  managerName: "Gerente",
  managerEmail: "Email gerente",
  managerPhone: "Tel. gerente",
  deliveryFee: "Costo envío",
  preparationTimeMinutes: "Prep. (min)",
  deliveryTimeMinutes: "Entrega (min)",
  pickupAvailable: "Pick-up",
  deliveryAvailable: "Delivery",
  deliveryRadiusKm: "Radio entrega",
  minimumOrder: "Pedido mínimo",
  freeDeliveryFrom: "Envío gratis desde",
  pickupSlotIntervalMinutes: "Intervalo slots",
  pickupSlotCapacity: "Capacidad slots",
  mapsUrl: "Maps",
  imageUrl: "Imagen",
  userId: "Usuario",
  role: "Rol",
  isPrimary: "Responsable principal",
  code: "Código",
  id: "ID",
};

const ACTION_LABELS: Record<string, string> = {
  branch_created: "Sucursal creada",
  branch_updated: "Sucursal actualizada",
  branch_deactivated: "Sucursal desactivada",
  branch_archived: "Sucursal archivada",
  branch_duplicated: "Sucursal duplicada",
  branch_code_change_warning: "Cambio de código",
  user_assigned: "Usuario asignado",
  user_removed: "Usuario removido",
  assignment_updated: "Asignación actualizada",
  primary_changed: "Responsable principal actualizado",
};

const SKIP_KEYS = new Set([
  "updatedAt",
  "createdAt",
  "notificationPreferences",
  "hours",
  "gallery",
  "links",
  "images",
  "specialHours",
]);

function formatValue(value: unknown): string {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "sí" : "no";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    return value.length > 80 ? `${value.slice(0, 77)}…` : value;
  }
  if (Array.isArray(value)) return `${value.length} elemento(s)`;
  try {
    const json = JSON.stringify(value);
    return json.length > 80 ? `${json.slice(0, 77)}…` : json;
  } catch {
    return String(value);
  }
}

export function branchAuditActionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action.replace(/_/g, " ");
}

export function summarizeBranchAuditChanges(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): string[] {
  const beforeObj = before && typeof before === "object" ? before : {};
  const afterObj = after && typeof after === "object" ? after : {};
  const keys = new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]);
  const changes: string[] = [];

  for (const key of keys) {
    if (SKIP_KEYS.has(key)) continue;
    const prev = beforeObj[key];
    const next = afterObj[key];
    if (JSON.stringify(prev) === JSON.stringify(next)) continue;
    const label = FIELD_LABELS[key] ?? key;
    if (prev === undefined) {
      changes.push(`${label}: ${formatValue(next)}`);
    } else if (next === undefined) {
      changes.push(`${label}: se quitó (${formatValue(prev)})`);
    } else {
      changes.push(`${label}: ${formatValue(prev)} → ${formatValue(next)}`);
    }
  }

  return changes;
}

export type BranchAuditEvent = {
  id: number;
  branchId: number;
  action: string;
  actionLabel: string;
  actorUserId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  createdAt: Date | string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  changes: string[];
};

export function serializeBranchAuditEvent(input: {
  id: number;
  branchId: number;
  action: string;
  actorUserId: string | null;
  createdAt: Date | string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  username?: string | null;
}): BranchAuditEvent {
  const fullName = [input.firstName, input.lastName].filter(Boolean).join(" ").trim();
  const actorName =
    fullName ||
    input.username ||
    input.email ||
    (input.actorUserId ? `Usuario ${input.actorUserId.slice(0, 8)}` : null);

  const changes = summarizeBranchAuditChanges(input.before, input.after);
  if (!changes.length) {
    changes.push(branchAuditActionLabel(input.action));
  }

  return {
    id: input.id,
    branchId: input.branchId,
    action: input.action,
    actionLabel: branchAuditActionLabel(input.action),
    actorUserId: input.actorUserId,
    actorName,
    actorEmail: input.email ?? null,
    createdAt: input.createdAt,
    before: input.before,
    after: input.after,
    changes,
  };
}
