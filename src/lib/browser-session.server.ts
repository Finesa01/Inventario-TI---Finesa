import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { getRequest, setCookie } from "@tanstack/react-start/server";
import { createClient, type Session } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/integrations/supabase/types";
import { requestSocket, trustedProxy } from "./request-origin.server";
import { databaseFetch } from "./database-telemetry.server";

export const SESSION_TTL_SECONDS = 8 * 60 * 60;
const schema = z.object({
  access: z.string().min(1).max(9000),
  refresh: z.string().min(1).max(1000),
  expires: z.number().int().positive(),
  absolute: z.number().int().positive(),
});
type BrowserSession = z.infer<typeof schema>;

function encryptionKey(secret = process.env.SUPABASE_SERVICE_ROLE_KEY) {
  if (!secret || secret.length < 24) throw new Error("No se configuró la clave privada de sesión.");
  return Buffer.from(hkdfSync("sha256", secret, "finesa-browser-session-v1", "cookie-aead", 32));
}

/** El navegador recibe únicamente un sobre AEAD; las credenciales nunca son legibles por JS. */
export function sealSession(session: BrowserSession, secret?: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret), iv);
  cipher.setAAD(Buffer.from("finesa-session-v1"));
  const body = Buffer.concat([
    cipher.update(JSON.stringify(schema.parse(session))),
    cipher.final(),
  ]);
  const sealed = Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
  if (sealed.length > 3800) throw new Error("La sesión excede el tamaño permitido.");
  return sealed;
}

export function openSession(value: string, secret?: string, now = Date.now()) {
  try {
    if (!/^[\w-]{40,3800}$/.test(value)) return null;
    const bytes = Buffer.from(value, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(secret), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from("finesa-session-v1"));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    const session = schema.parse(JSON.parse(plain.toString("utf8")));
    if (session.absolute <= now / 1000 || session.absolute > now / 1000 + SESSION_TTL_SECONDS + 60)
      return null;
    return session;
  } catch {
    return null;
  }
}

export function browserSessionCookie(request: Request) {
  const secure =
    process.env.DEPLOYMENT_MODE === "platform" ||
    !!requestSocket(request)?.encrypted ||
    (trustedProxy(request) && request.headers.get("x-forwarded-proto") === "https");
  return {
    name: secure ? "__Host-finesa-session" : "finesa-local-session",
    options: { httpOnly: true, secure, sameSite: "strict" as const, path: "/" },
  };
}

function writeSession(session: BrowserSession, request = getRequest()) {
  const cookie = browserSessionCookie(request);
  setCookie(cookie.name, sealSession(session), {
    ...cookie.options,
    maxAge: Math.max(0, Math.floor(session.absolute - Date.now() / 1000)),
  });
}

export function clearBrowserSession(request = getRequest()) {
  const cookie = browserSessionCookie(request);
  setCookie(cookie.name, "", { ...cookie.options, maxAge: 0 });
}

export function establishBrowserSession(
  session: Pick<Session, "access_token" | "refresh_token" | "expires_at">,
) {
  const now = Math.floor(Date.now() / 1000);
  // Auth emite expires_at. El fallback solo conserva compatibilidad con proveedores antiguos.
  const jwt = JSON.parse(
    Buffer.from(session.access_token.split(".")[1] || "", "base64url").toString("utf8"),
  );
  writeSession({
    access: session.access_token,
    refresh: session.refresh_token,
    expires: session.expires_at || jwt.exp || now + 300,
    absolute: now + SESSION_TTL_SECONDS,
  });
}

export function userSupabase(access: string) {
  return createClient<Database>(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
    global: { headers: { Authorization: `Bearer ${access}` }, fetch: databaseFetch },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

// Coalesce concurrent refreshes, including parallel REST requests carrying the previous cookie.
// Entries contain secrets only in server RAM, expire after 30 s and are bounded.
const refreshes = new Map<string, { expires: number; value: Promise<BrowserSession | null> }>();

async function refreshSession(session: BrowserSession) {
  const key = createHash("sha256").update(session.refresh).digest("hex");
  const now = Date.now();
  for (const [id, entry] of refreshes) if (entry.expires < now) refreshes.delete(id);
  let entry = refreshes.get(key);
  if (!entry) {
    if (refreshes.size >= 1000) throw new Error("Servicio de sesión temporalmente ocupado.");
    entry = {
      expires: now + 30_000,
      value: (async () => {
        const client = userSupabase(session.access);
        const result = await client.auth.refreshSession({ refresh_token: session.refresh });
        const renewed = result.data.session;
        if (result.error || !renewed) return null;
        return {
          access: renewed.access_token,
          refresh: renewed.refresh_token,
          expires: renewed.expires_at!,
          absolute: session.absolute,
        };
      })(),
    };
    refreshes.set(key, entry);
  }
  return entry.value;
}

/** No acepta Authorization del navegador ni sesiones locales previas al BFF. */
export async function resolveBrowserSession(request = getRequest()) {
  const name = browserSessionCookie(request).name;
  const candidates = (request.headers.get("cookie") || "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));
  if (candidates.length !== 1) return null;
  let session = openSession(candidates[0]!.slice(name.length + 1));
  if (!session) {
    clearBrowserSession(request);
    return null;
  }
  if (session.expires <= Date.now() / 1000 + 60) {
    session = await refreshSession(session);
    if (!session) {
      clearBrowserSession(request);
      return null;
    }
    writeSession(session, request);
  }
  const client = userSupabase(session.access);
  const authorization = await client.rpc("sesion_ad_autorizada");
  if (authorization.error) throw new Error("No se pudo verificar la sesión corporativa.");
  if (authorization.data !== true) {
    clearBrowserSession(request);
    return null;
  }
  return { session, client };
}

/** CSRF estricto para el BFF; CORS externo no está habilitado. */
export function browserRequestAllowed(request: Request) {
  let expected: string;
  try {
    expected =
      process.env.DEPLOYMENT_MODE === "platform"
        ? new URL(process.env.APP_ORIGIN!).origin
        : new URL(request.url).origin;
  } catch {
    return false;
  }
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (origin && origin !== expected) return false;
  if (site && !["same-origin", "none"].includes(site)) return false;
  if (!["GET", "HEAD"].includes(request.method))
    return origin === expected && request.headers.get("x-finesa-request") === "1";
  return true;
}
