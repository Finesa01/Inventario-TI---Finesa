import {
  browserRequestAllowed,
  clearBrowserSession,
  resolveBrowserSession,
} from "./browser-session.server";
import { databaseFetch } from "./database-telemetry.server";

const json = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { "Cache-Control": "no-store", Vary: "Cookie, Origin" },
  });
const requestHeaders = [
  "content-type",
  "accept",
  "prefer",
  "range",
  "range-unit",
  "content-range",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "x-upsert",
  "cache-control",
  "x-client-info",
];
const responseHeaders = [
  "content-type",
  "content-range",
  "range-unit",
  "accept-ranges",
  "etag",
  "last-modified",
  "content-disposition",
  "x-total-count",
  "preference-applied",
  "location",
];
const tables = [
  "actas",
  "equipos",
  "reportes_falla",
  "certificaciones",
  "certificacion_respuestas",
];
const liveConnections = new Map<string, number>();

export function browserStorageUrl(value: string) {
  const url = new URL(value);
  if (
    url.origin !== new URL(process.env.SUPABASE_URL!).origin ||
    !url.pathname.startsWith("/storage/v1/")
  )
    throw new Error("Dirección de almacenamiento no válida.");
  return `/api/backend${url.pathname}${url.search}`;
}

async function readBoundedUpload(request: Request, max = 12 * 1024 * 1024) {
  if (Number(request.headers.get("content-length") || 0) > max)
    throw new Error("El archivo excede el límite permitido.");
  if (!request.body) throw new Error("Falta el archivo.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw new Error("El archivo excede el límite permitido.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks);
}

async function validatedUpload(request: Request, headers: Headers): Promise<BodyInit> {
  const { normalizarAdjunto } = await import("./adjuntos.server");
  const bytes = await readBoundedUpload(request);
  const type = request.headers.get("content-type") || "";
  if (type.startsWith("multipart/form-data;")) {
    const parsed = await new Request("http://upload.invalid", {
      method: "POST",
      headers: { "content-type": type },
      body: bytes,
    }).formData();
    const file = parsed.get("file");
    if (!(file instanceof Blob)) throw new Error("Falta el archivo adjunto.");
    const clean = await normalizarAdjunto(new Uint8Array(await file.arrayBuffer()), file.type);
    const form = new FormData();
    form.set(
      "file",
      new Blob([new Uint8Array(clean.bytes)], { type: clean.contentType }),
      "documento." + clean.extension,
    );
    form.set("cacheControl", "0");
    headers.delete("content-type");
    return form;
  }
  const clean = await normalizarAdjunto(bytes, type);
  headers.set("content-type", clean.contentType);
  return new Uint8Array(clean.bytes);
}

async function eventStream(
  request: Request,
  resolved: NonNullable<Awaited<ReturnType<typeof resolveBrowserSession>>>,
) {
  const { client, session } = resolved;
  const claims = JSON.parse(
    Buffer.from(session.access.split(".")[1]!, "base64url").toString("utf8"),
  );
  const identity = String(claims.sub);
  const [staff, employee] = await Promise.all([
    client.rpc("is_staff", { _user_id: identity }),
    client.rpc("has_role", { _user_id: identity, _role: "empleado" }),
  ]);
  if (staff.error || employee.error || (staff.data !== true && employee.data !== true))
    return json({ error: "No tiene acceso a eventos operativos." }, 403);
  if ((liveConnections.get(identity) || 0) >= 8)
    return json({ error: "Demasiadas conexiones." }, 429);
  liveConnections.set(identity, (liveConnections.get(identity) || 0) + 1);
  const channel = client.channel(`browser-${crypto.randomUUID()}`);
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (!closed)
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      const heartbeat = setInterval(() => {
        if (!closed) controller.enqueue(encoder.encode(": keepalive\n\n"));
      }, 15_000);
      // Reconnect regularly: check revocation/absolute TTL and refresh the HttpOnly cookie.
      const deadline = setTimeout(() => cleanup(), 50_000);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        clearTimeout(deadline);
        request.signal.removeEventListener("abort", cleanup);
        liveConnections.set(identity, Math.max(0, (liveConnections.get(identity) || 1) - 1));
        if (!liveConnections.get(identity)) liveConnections.delete(identity);
        void client.removeChannel(channel);
        try {
          controller.close();
        } catch {
          /* The consumer may have cancelled first. */
        }
      };
      request.signal.addEventListener("abort", cleanup, { once: true });
      if (request.signal.aborted) {
        cleanup();
        return;
      }
      // Forward table invalidations only. Credentials and row data remain private.
      for (const table of tables)
        channel.on("postgres_changes", { event: "*", schema: "public", table }, () =>
          send("change", { table }),
        );
      void client.realtime
        .setAuth(session.access)
        .then(() => {
          if (closed) return;
          channel.subscribe((status) => {
            if (status === "SUBSCRIBED") send("ready", {});
            else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) cleanup();
          });
        })
        .catch(cleanup);
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
      Vary: "Cookie, Origin",
    },
  });
}

export function backendTarget(path: string, search: string, base = process.env.SUPABASE_URL!) {
  if (
    !/^\/(?:rest\/v1\/(?:rpc\/)?[a-zA-Z_][a-zA-Z0-9_]*|storage\/v1\/(?:object|render\/image)\/[^\\]+)$/.test(
      path,
    )
  )
    return null;
  if (/%(?:2f|5c|2e|00)/i.test(path) || path.includes("..")) return null;
  const target = new URL(base);
  target.pathname = path;
  target.search = search;
  target.hash = "";
  return target;
}

/** Mounted by request middleware before route rendering; never an open forwarding proxy. */
export async function handleBrowserBackend(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const backend = url.pathname.startsWith("/api/backend/");
  if (!backend && !["/api/session", "/api/events"].includes(url.pathname)) return;
  if (!browserRequestAllowed(request)) return json({ error: "Origen no autorizado." }, 403);
  if (request.method === "OPTIONS") return json({ error: "CORS externo no permitido." }, 403);
  try {
    const resolved = await resolveBrowserSession(request);
    if (url.pathname === "/api/session") {
      if (request.method === "POST") {
        if (resolved) {
          // Logout revokes the Auth session and the FK-backed AD authorization immediately.
          const result = await resolved.client.auth.admin.signOut(resolved.session.access, "local");
          if (result.error)
            return json({ error: "No se pudo revocar la sesión. Intente nuevamente." }, 503);
          const { registrarAuditoria } = await import("./firmas.server");
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const claims = JSON.parse(
            Buffer.from(resolved.session.access.split(".")[1]!, "base64url").toString("utf8"),
          );
          try {
            await registrarAuditoria(
              supabaseAdmin,
              String(claims.sub),
              "sesion",
              "LOGOUT",
              String(claims.sub),
              "Cierre de sesión corporativa",
            );
          } catch {
            console.warn("[Sesion] No se pudo registrar la auditoría del cierre ya revocado.");
          }
        }
        clearBrowserSession(request);
        return json({ user: null });
      }
      if (request.method !== "GET") return json({ error: "Método no permitido." }, 405);
      if (!resolved) return json({ user: null });
      const user = await resolved.client.auth.getUser(resolved.session.access);
      if (user.error || !user.data.user) {
        clearBrowserSession(request);
        return json({ user: null });
      }
      return json({ user: user.data.user, expires_at: resolved.session.absolute });
    }
    if (!resolved) return json({ error: "Su sesión terminó. Ingrese nuevamente." }, 401);
    if (url.pathname === "/api/events") {
      if (request.method !== "GET") return json({ error: "Método no permitido." }, 405);
      return eventStream(request, resolved);
    }
    if (!["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"].includes(request.method))
      return json({ error: "Método no permitido." }, 405);
    const target = backendTarget(url.pathname.slice("/api/backend".length), url.search);
    if (!target) return json({ error: "Ruta no autorizada." }, 404);
    if (target.pathname.startsWith("/storage/v1/") && !["GET", "HEAD"].includes(request.method)) {
      const signingOrList =
        request.method === "POST" &&
        /^\/storage\/v1\/object\/(?:sign|list)\/(?:facturas|actas)(?:\/|$)/.test(target.pathname);
      const upload =
        ["POST", "PUT"].includes(request.method) &&
        target.pathname.startsWith("/storage/v1/object/facturas/");
      const removal =
        request.method === "DELETE" && target.pathname === "/storage/v1/object/facturas";
      if (!signingOrList && !upload && !removal)
        return json({ error: "Operación de almacenamiento no autorizada." }, 403);
    }
    const headers = new Headers();
    for (const key of requestHeaders) {
      const value = request.headers.get(key);
      if (value !== null) headers.set(key, value);
    }
    headers.set("apikey", process.env.SUPABASE_PUBLISHABLE_KEY!);
    headers.set("Authorization", `Bearer ${resolved.session.access}`);
    if (
      request.headers.has("content-encoding") &&
      request.headers.get("content-encoding") !== "identity"
    )
      return json({ error: "Codificación no permitida." }, 415);
    let body: BodyInit | ReadableStream<Uint8Array> | null | undefined = ["GET", "HEAD"].includes(
      request.method,
    )
      ? undefined
      : request.body;
    if (
      ["POST", "PUT"].includes(request.method) &&
      /^\/storage\/v1\/object\/(?!sign\/|list\/|copy$|move$)/.test(target.pathname)
    ) {
      if (!target.pathname.startsWith("/storage/v1/object/facturas/"))
        return json({ error: "Carga no autorizada." }, 403);
      try {
        body = await validatedUpload(request, headers);
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : "Archivo inválido." }, 400);
      }
    } else if (body) {
      try {
        body = await readBoundedUpload(request, 1024 * 1024);
      } catch {
        return json({ error: "Solicitud demasiado grande." }, 413);
      }
    }
    const upstream = await databaseFetch(target, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]),
      ...(body ? { duplex: "half" } : {}),
    } as RequestInit);
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      return json({ error: "El backend devolvió una redirección no autorizada." }, 502);
    }
    const outgoing = new Headers({ "Cache-Control": "no-store", Vary: "Cookie, Origin" });
    for (const key of responseHeaders) {
      const value = upstream.headers.get(key);
      if (value !== null && key !== "location") outgoing.set(key, value);
    }
    if (
      ["GET", "HEAD"].includes(request.method) &&
      /^\/storage\/v1\/(?:object|render)\//.test(target.pathname)
    ) {
      outgoing.set("Content-Disposition", "attachment");
      outgoing.set(
        "Content-Security-Policy",
        "sandbox; default-src 'none'; frame-ancestors 'none'",
      );
      outgoing.set("X-Content-Type-Options", "nosniff");
    }
    return new Response(upstream.body, { status: upstream.status, headers: outgoing });
  } catch {
    // Do not log target URLs, bodies, JWTs, cookies or provider messages.
    return json(
      { error: "El servicio no está disponible temporalmente. Intente nuevamente." },
      503,
    );
  }
}
