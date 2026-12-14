import { readFileSync } from "node:fs";
import { loadAppSecrets, validateBuild } from "./settings.mjs";
loadAppSecrets(process.env.APP_SECRETS_FILE || "/run/secrets/app.env");
validateBuild(JSON.parse(readFileSync(".output/build-config.json", "utf8")));
await import("../../.output/server/index.mjs");
