import { createCipheriv } from "node:crypto";
import { z } from "zod";

export const usuarioADSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9._-]+$/)
  .transform((value) => value.toLowerCase());

export class ErrorAccesoAD extends Error {
  constructor() {
    super(
      "No fue posible validar el acceso corporativo. Revise su usuario y contraseña o intente más tarde.",
    );
  }
}

// Plataforma confirmó que el microservicio solo habla HTTP. No aceptar nombres
// DNS, otros puertos ni rutas: la excepción se limita a los destinos aprobados.
const serviciosHttpInternos = new Set([
  "http://10.238.56.132:8129/userinfo",
  "http://10.240.42.243:8127/userinfo",
]);

export function configuracionAD(env: NodeJS.ProcessEnv = process.env) {
  if (env.AD_ENABLED !== "true") throw new ErrorAccesoAD();
  const url = new URL(env.AD_API_URL || "");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const httpPermitido =
    url.protocol === "http:" &&
    ((env.AD_ALLOW_HTTP_FINESA === "true" && serviciosHttpInternos.has(url.href)) ||
      (env.DEPLOYMENT_MODE !== "platform" && local));
  if (
    (url.protocol !== "https:" && !httpPermitido) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/userinfo")
  )
    throw new ErrorAccesoAD();
  // DecoderService.java usa getBytes("UTF-8"), no claves hex ni Base64.
  const key = Buffer.from(env.AD_AES_KEY || "", "utf8");
  const iv = Buffer.from(env.AD_AES_IV || "", "utf8");
  if (
    env.AD_CIPHER !== "AES/CBC/PKCS5Padding" ||
    ![16, 24, 32].includes(key.length) ||
    iv.length !== 16
  )
    throw new ErrorAccesoAD();
  return { url, key, iv, algorithm: `aes-${key.length * 8}-cbc` };
}

export function accesoADDisponible() {
  try {
    configuracionAD();
    return true;
  } catch {
    return false;
  }
}

export function cifrarCampoAD(value: string, config: ReturnType<typeof configuracionAD>) {
  const cipher = createCipheriv(config.algorithm, config.key, config.iv);
  // PKCS#7 de Node equivale a PKCS5Padding de JCE para AES (bloques de 16 bytes).
  return Buffer.concat([cipher.update(value, "utf8"), cipher.final()])
    .toString("base64")
    .replaceAll("+", "|")
    .replaceAll("/", "_")
    .replaceAll("=", "-");
}

export async function autenticarAD(usuario: string, password: string) {
  try {
    const config = configuracionAD();
    const response = await fetch(config.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        usuario: cifrarCampoAD(usuario, config),
        password: cifrarCampoAD(password, config),
      }),
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new ErrorAccesoAD();
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 16384) throw new ErrorAccesoAD();
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    const identity = z
      .object({ statusProcess: z.literal("success"), usuario: usuarioADSchema })
      .parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (identity.usuario !== usuario) throw new ErrorAccesoAD();
    // No usar correo, cargo (rol) ni departamento (grupo) para conceder acceso.
    return identity;
  } catch {
    // No propagar respuestas, cabeceras, contraseñas ni errores del proveedor.
    throw new ErrorAccesoAD();
  }
}
