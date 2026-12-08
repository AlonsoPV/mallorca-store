import assert from "node:assert/strict";
import test from "node:test";
import { shouldPromoteInitialAdmin } from "./initial-admin.ts";

test("shouldPromoteInitialAdmin is fail-safe when INITIAL_ADMIN_EMAIL is unset", () => {
  assert.equal(
    shouldPromoteInitialAdmin(
      { email: "anyone@example.com", role: "customer" },
      undefined,
    ),
    false,
  );
  assert.equal(
    shouldPromoteInitialAdmin(
      { email: "anyone@example.com", role: "customer" },
      "",
    ),
    false,
  );
});

test("shouldPromoteInitialAdmin promotes only exact email match", () => {
  assert.equal(
    shouldPromoteInitialAdmin(
      { email: "Owner@Example.com", role: "customer" },
      "owner@example.com",
    ),
    true,
  );
  assert.equal(
    shouldPromoteInitialAdmin(
      { email: "other@example.com", role: "customer" },
      "owner@example.com",
    ),
    false,
  );
  assert.equal(
    shouldPromoteInitialAdmin(
      { email: "owner@example.com", role: "admin" },
      "owner@example.com",
    ),
    false,
  );
});
