import { contentSecurityPolicy, securityHeaders } from "./http-security";
import { requestSocket, trustedProxy } from "./request-origin.server";

export function applicationOrigin(request: Request) {
  return process.env.DEPLOYMENT_MODE === "platform"
    ? new URL(process.env.APP_ORIGIN!).origin
    : new URL(request.url).origin;
}

/** Same-origin application; no wildcard CORS and no credential sharing with other apps. */
export function corsRejection(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if (origin && origin !== applicationOrigin(request))
    return new Response("Origen no autorizado", { status: 403 });
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  return null;
}

export function secureResponse(request: Request, response: Response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(securityHeaders)) headers.set(key, value);
  if (!headers.has("Content-Security-Policy"))
    headers.set("Content-Security-Policy", contentSecurityPolicy());
  if (
    process.env.DEPLOYMENT_MODE === "platform" ||
    requestSocket(request)?.encrypted ||
    (trustedProxy(request) && request.headers.get("x-forwarded-proto") === "https")
  )
    headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  for (const key of Array.from(headers.keys()))
    if (key.startsWith("access-control-")) headers.delete(key);
  if (request.headers.get("origin") === applicationOrigin(request)) {
    headers.set("Access-Control-Allow-Origin", applicationOrigin(request));
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
    headers.set(
      "Access-Control-Allow-Headers",
      "Content-Type, X-Finesa-Request, X-TSS-Serialized, X-TSR-Redirect",
    );
  }
  const vary = new Set(
    (headers.get("Vary") || "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean),
  );
  vary.add("Origin");
  headers.set("Vary", [...vary].join(", "));
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Validate byte length before the framework deserializes server-function arguments. */
export async function requestSizeRejection(request: Request): Promise<Response | null> {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method) || !request.body) return null;
  // The BFF performs bounded reads and file-content validation with its own upload limit.
  if (new URL(request.url).pathname.startsWith("/api/backend/")) return null;
  const limit = 4 * 1024 * 1024;
  if (
    request.headers.has("content-encoding") &&
    request.headers.get("content-encoding") !== "identity"
  )
    return new Response("Codificación no permitida", { status: 415 });
  if (Number(request.headers.get("content-length")) > limit)
    return new Response("Solicitud demasiado grande", { status: 413 });
  const reader = request.clone().body!.getReader();
  let length = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) return null;
      length += result.value.length;
      if (length > limit) return new Response("Solicitud demasiado grande", { status: 413 });
    }
  } finally {
    // Do not await cancellation of one branch of a tee while the framework owns the other.
    void reader.cancel().catch(() => {});
  }
}
