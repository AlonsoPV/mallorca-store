export const INVENTORY_RECONCILIATION_REQUIRED = "INVENTORY_RECONCILIATION_REQUIRED";

export function needsInventoryCommitRecovery(order: {
  paymentStatus?: string | null;
  inventoryCommittedAt?: Date | string | null;
}): boolean {
  return order.paymentStatus === "paid" && !order.inventoryCommittedAt;
}

export async function assertInventoryReadyForFulfillment(order: {
  id: string;
  paymentStatus?: string | null;
  inventoryCommittedAt?: Date | string | null;
  paymentMethod?: string | null;
}): Promise<void> {
  if (!needsInventoryCommitRecovery(order)) return;
  throw Object.assign(new Error("Inventory reconciliation required before fulfillment"), {
    httpStatus: 409,
    code: INVENTORY_RECONCILIATION_REQUIRED,
    publicMessage:
      "El pago está capturado pero el inventario no se ha comprometido. Conciliar inventario antes de preparar o completar el pedido.",
  });
}
