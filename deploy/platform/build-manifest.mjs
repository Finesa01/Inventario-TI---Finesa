import { writeFileSync } from "node:fs";
const values = {
  url: process.env.VITE_SUPABASE_URL,
  key: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
};
if (!values.url || !values.key) throw new Error("Falta configuración pública para compilar.");
writeFileSync(".output/build-config.json", JSON.stringify(values));
