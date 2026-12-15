import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

export function readSmtpConfig(runtime) {
  const path = join(runtime, "smtp.env");
  if (!existsSync(path)) return {};
  const config = parseEnv(readFileSync(path, "utf8"));
  return Object.fromEntries(
    ["ACTAS_SMTP_HOST", "ACTAS_SMTP_NAME", "ACTAS_SMTP_USER", "ACTAS_SMTP_PASSWORD"]
      .filter((key) => config[key] !== undefined)
      .map((key) => [key, config[key]]),
  );
}
