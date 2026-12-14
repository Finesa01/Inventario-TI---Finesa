import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/health/ready")({
  server: {
    handlers: {
      GET: async () => {
        try {
          const responses = await Promise.all(
            ["/auth/v1/health", "/rest/v1/actas?select=id&limit=0", "/storage/v1/status"].map(
              (path) =>
                fetch(process.env.SUPABASE_URL + path, {
                  headers: {
                    apikey: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
                    Authorization: "Bearer " + (process.env.SUPABASE_SERVICE_ROLE_KEY || ""),
                  },
                  signal: AbortSignal.timeout(3000),
                }),
            ),
          );
          const ready = responses.every((response) => response.ok);
          await Promise.all(responses.map((response) => response.body?.cancel()));
          return Response.json(
            { status: ready ? "ready" : "unavailable" },
            {
              status: ready ? 200 : 503,
              headers: { "Cache-Control": "no-store" },
            },
          );
        } catch {
          return Response.json(
            { status: "unavailable" },
            {
              status: 503,
              headers: { "Cache-Control": "no-store" },
            },
          );
        }
      },
    },
  },
});
