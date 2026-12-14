import { trustedProxy } from "./request-origin.server";

type NodeRequest = Request & {
  runtime?: { node?: { req?: { socket?: { remoteAddress?: string; encrypted?: boolean } } } };
};

const loopbackHost = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host);

/** Las contraseñas corporativas solo se reciben por TLS o desde el mismo equipo. */
export function transporteADSeguro(request: Request) {
  try {
    const url = new URL(request.url);
    const origin = new URL(request.headers.get("origin") || request.url);
    const socket = (request as NodeRequest).runtime?.node?.req?.socket;
    if (process.env.DEPLOYMENT_MODE === "platform") {
      return (
        trustedProxy(request) &&
        request.headers.get("x-forwarded-proto") === "https" &&
        origin.origin === process.env.APP_ORIGIN &&
        origin.protocol === "https:"
      );
    }
    if (socket?.encrypted) return origin.protocol === "https:";
    const localPeer = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
      socket?.remoteAddress || "",
    );
    if (!localPeer) return false;
    if (
      url.protocol === "http:" &&
      loopbackHost(url.hostname) &&
      origin.protocol === "http:" &&
      loopbackHost(origin.hostname)
    )
      return true;
    // Solo confiar en TLS terminado por un proxy del mismo equipo, nunca en
    // X-Forwarded-Proto enviado directamente desde la LAN.
    return request.headers.get("x-forwarded-proto") === "https" && origin.protocol === "https:";
  } catch {
    return false;
  }
}
