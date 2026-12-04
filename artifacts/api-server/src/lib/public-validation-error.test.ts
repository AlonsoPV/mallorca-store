import assert from "node:assert/strict";
import test from "node:test";
import { publicValidationError } from "./public-validation-error.ts";

test("publicValidationError hides schema dumps", () => {
  assert.equal(
    publicValidationError("Datos inválidos", "Expected string, received number"),
    "Datos inválidos",
  );
  assert.equal(publicValidationError("Datos inválidos", "Ingresa un correo válido"), "Ingresa un correo válido");
});
