import { BlockList, isIP } from "node:net";

type SocketRequest = Request & {
  runtime?: { node?: { req?: { socket?: { remoteAddress?: string; encrypted?: boolean } } } };
};

export function requestSocket(request: Request) {
  return (request as SocketRequest).runtime?.node?.req?.socket;
}

/** Only individual proxy addresses are trusted, never an entire Docker subnet. */
export function trustedProxy(request: Request, config = process.env.TRUSTED_PROXY_IPS || "") {
  const peer = requestSocket(request)?.remoteAddress;
  if (!peer || !isIP(peer) || !config.trim()) return false;
  const list = new BlockList();
  for (const value of config.split(",").map((v) => v.trim())) {
    const family = isIP(value);
    if (!family) return false;
    list.addAddress(value, family === 4 ? "ipv4" : "ipv6");
  }
  return list.check(peer, isIP(peer) === 4 ? "ipv4" : "ipv6");
}

export function observedClientIp(request: Request): string | undefined {
  const peer = requestSocket(request)?.remoteAddress;
  if (!peer || !isIP(peer)) return undefined;
  if (!trustedProxy(request)) return peer;
  // Nginx replaces X-Forwarded-For with one address. Chains are rejected.
  const forwarded = request.headers.get("x-forwarded-for")?.trim();
  return forwarded && isIP(forwarded) ? forwarded : undefined;
}
