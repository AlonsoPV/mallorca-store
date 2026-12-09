import assert from "node:assert/strict";
import test from "node:test";
import {
  branchAuditActionLabel,
  serializeBranchAuditEvent,
  summarizeBranchAuditChanges,
} from "./branch-audit.ts";

test("branchAuditActionLabel maps known actions", () => {
  assert.equal(branchAuditActionLabel("branch_updated"), "Sucursal actualizada");
  assert.equal(branchAuditActionLabel("user_assigned"), "Usuario asignado");
});

test("summarizeBranchAuditChanges shows before → after", () => {
  const changes = summarizeBranchAuditChanges(
    { name: "Lomas", status: "active", address: "Av 1" },
    { name: "Lomas Norte", status: "active", phone: "5512345678" },
  );
  assert.ok(changes.some((line) => line.includes("Nombre") && line.includes("Lomas Norte")));
  assert.ok(changes.some((line) => line.includes("Teléfono")));
  assert.ok(!changes.some((line) => line.includes("Estado")));
});

test("serializeBranchAuditEvent includes actor and fallback change", () => {
  const event = serializeBranchAuditEvent({
    id: 1,
    branchId: 2,
    action: "branch_created",
    actorUserId: "user_1",
    createdAt: new Date("2026-03-09T12:00:00Z"),
    before: null,
    after: { name: "Reforma" },
    firstName: "Ana",
    lastName: "Pérez",
    email: "ana@example.com",
  });
  assert.equal(event.actorName, "Ana Pérez");
  assert.equal(event.actionLabel, "Sucursal creada");
  assert.ok(event.changes.length >= 1);
  assert.ok(event.changes[0].includes("Nombre") || event.changes[0].includes("Sucursal"));
});
