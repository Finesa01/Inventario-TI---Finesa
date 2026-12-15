import { createStart, createCsrfMiddleware, createMiddleware } from "@tanstack/react-start";
import { attachSupabaseAuth } from "./integrations/supabase/auth-attacher";
import { allowedCsrfOrigin } from "./lib/csrf-origin";

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
  origin: allowedCsrfOrigin,
});

const internalNetworkMiddleware = createMiddleware().server(async ({ next }) => {
  const { getRequest } = await import("@tanstack/react-start/server");
  const { restrictInternalNetwork } = await import("./lib/network-access.server");
  const denied = restrictInternalNetwork(getRequest());
  if (denied) return denied;
  const { handleBrowserBackend } = await import("./lib/browser-backend.server");
  return (await handleBrowserBackend(getRequest())) || next();
});

export const startInstance = createStart(() => ({
  requestMiddleware: [internalNetworkMiddleware, csrfMiddleware],
  functionMiddleware: [attachSupabaseAuth],
}));
