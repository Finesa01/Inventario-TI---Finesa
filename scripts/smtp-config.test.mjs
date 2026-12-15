import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readSmtpConfig } from "./smtp-config.mjs";

test("carga solo configuración SMTP y conserva caracteres del secreto", () => {
  const dir = mkdtempSync(join(tmpdir(), "finesa-smtp-test-"));
  try {
    assert.deepEqual(readSmtpConfig(dir), {});
    writeFileSync(
      join(dir, "smtp.env"),
      "ACTAS_SMTP_PASSWORD='test$*#value'\nACTAS_SMTP_HOST=smtp.office365.com\nACTAS_SMTP_NAME=inventario.finesa.local\nACTAS_SMTP_USER=automatizacionti@finesa.com.co\nVITE_PASSWORD=forbidden\n",
    );
    assert.deepEqual(readSmtpConfig(dir), {
      ACTAS_SMTP_HOST: "smtp.office365.com",
      ACTAS_SMTP_NAME: "inventario.finesa.local",
      ACTAS_SMTP_USER: "automatizacionti@finesa.com.co",
      ACTAS_SMTP_PASSWORD: "test$*#value",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
