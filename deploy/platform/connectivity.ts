import { loadAppSecrets } from "./settings.mjs";
import { transporteCorreo } from "../../src/lib/correo.server";
import { obtenerIdentidadAD } from "../../src/lib/ad-directory.server";
import { usuarioADSchema } from "../../src/lib/ad-client.server";

async function main() {
  loadAppSecrets(process.env.APP_SECRETS_FILE || "/run/secrets/app.env");
  if (process.argv[2] === "smtp") {
    const transport = transporteCorreo();
    try {
      await transport.verify();
      console.log("SMTP: conexión, STARTTLS y autenticación correctos. No se enviaron mensajes.");
    } finally {
      transport.close();
    }
  } else if (process.argv[2] === "ldaps") {
    const user = usuarioADSchema.parse(process.argv[3]);
    await obtenerIdentidadAD(user);
    console.log("LDAPS: consulta de usuario activo con nombre y correo correcta.");
  } else {
    throw new Error("Uso: connectivity.mjs smtp | ldaps USUARIO");
  }
}
main().catch(() => {
  console.error(
    "No se pudo verificar la conexión. Revise configuración, certificados, permisos y conectividad.",
  );
  process.exitCode = 1;
});
