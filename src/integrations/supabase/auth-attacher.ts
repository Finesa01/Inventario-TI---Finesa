import { createMiddleware } from "@tanstack/react-start";

export const attachSupabaseAuth = createMiddleware({ type: "function" }).client(
  async ({ next }) => {
    if (typeof window === "undefined") return next();
    // Same-origin fetch carries the HttpOnly cookie. No bearer token enters JavaScript.
    return next({ headers: { "x-finesa-request": "1" } });
  },
);
