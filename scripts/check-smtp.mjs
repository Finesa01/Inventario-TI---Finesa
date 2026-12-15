import { resolveLocalRuntime } from "./local-runtime.mjs";
import { readSmtpConfig } from "./smtp-config.mjs";
import { buzonCorreo, transporteCorreo, clasificarErrorCorreo } from "../src/lib/correo.server.ts";

Object.assign(process.env, readSmtpConfig(resolveLocalRuntime()));
let transport;
try {
  transport = transporteCorreo();
  await transport.verify();
  console.log("Conexión STARTTLS y autenticación SMTP verificadas.");
  if (process.argv.includes("--send-test")) {
    const result = await transport.sendMail({
      from: { name: "Finesa · Inventario TI", address: buzonCorreo() },
      to: buzonCorreo(),
      subject: "Prueba técnica de envío de actas · Sin acción requerida",
      text: "Prueba controlada del envío SMTP de Finesa Inventario TI. Este mensaje no corresponde a un acta real y no registra ninguna firma ni movimiento de inventario.",
    });
    console.log(
      result.accepted.length
        ? "Mensaje de prueba aceptado por SMTP para el mismo buzón configurado."
        : "El destinatario de prueba fue rechazado.",
    );
  }
} catch (error) {
  const e = error;
  console.error(clasificarErrorCorreo(error).mensaje);
  console.error(
    JSON.stringify({ code: e?.code, responseCode: e?.responseCode, command: e?.command }),
  );
  process.exitCode = 1;
} finally {
  transport?.close();
}
