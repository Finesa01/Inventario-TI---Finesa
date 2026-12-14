import { BlockList, isIP } from "node:net";
import { observedClientIp, trustedProxy } from "./request-origin.server";

let cachedConfig: string | undefined;
let cachedNetworks: BlockList | undefined;
const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");
const healthPaths = new Set(["/health/live", "/health/ready"]);

function allowedNetworks(config: string): BlockList {
  if (config === cachedConfig && cachedNetworks) return cachedNetworks;
  const networks = new BlockList();

  for (const cidr of config
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)) {
    const parts = cidr.split("/");
    const address = parts[0]!;
    const family = isIP(address);
    const prefix = Number(parts[1]);
    if (
      parts.length !== 2 ||
      !family ||
      !/^\d+$/.test(parts[1]!) ||
      !Number.isInteger(prefix) ||
      prefix < 1 ||
      prefix > (family === 4 ? 32 : 128)
    ) {
      throw new Error("INTERNAL_NETWORK_CIDRS contiene una red no valida.");
    }
    networks.addSubnet(address, prefix, family === 4 ? "ipv4" : "ipv6");
  }
  cachedConfig = config;
  cachedNetworks = networks;
  return networks;
}

/** TCP directo o una única IP reemplazada por el proxy explícitamente autorizado. */
export function restrictInternalNetwork(
  request: Request,
  config = process.env["INTERNAL_NETWORK_CIDRS"] || "",
): Response | undefined {
  const peer = observedClientIp(request);
  const family = peer ? isIP(peer) : 0;
  try {
    // Validate the complete configuration before applying any local health exception.
    const networks = allowedNetworks(config);
    if (family) {
      const type = family === 4 ? "ipv4" : "ipv6";
      if (networks.check(peer!, type)) return;
      // Forwarded loopback is never a local probe. Production business routes still
      // require an authorized corporate source, including requests originating on the host.
      if (
        !trustedProxy(request) &&
        loopback.check(peer!, type) &&
        (process.env.DEPLOYMENT_MODE !== "platform" ||
          healthPaths.has(new URL(request.url).pathname))
      )
        return;
    }
  } catch {
    // Una configuracion invalida nunca permite el acceso por defecto.
  }
  return new Response(
    "Acceso disponible unicamente desde la red corporativa o la VPN autorizada.",
    {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    },
  );
}
