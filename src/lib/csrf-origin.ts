import { createServerOnlyFn } from "@tanstack/react-start";

/** Match the deployed HTTPS origin, even when Nginx reaches Node over private HTTP. */
export const allowedCsrfOrigin = createServerOnlyFn(
  async (origin: string, ctx: { request: Request }) => {
    const { applicationOrigin } = await import("./http-security.server");
    return origin === applicationOrigin(ctx.request);
  },
);
