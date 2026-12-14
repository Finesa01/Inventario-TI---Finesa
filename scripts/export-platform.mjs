// Source Windows installation only. The Linux server uses finesa.sh.
import { spawnSync } from "node:child_process";
import { mkdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createConnection } from "node:net";
import { resolveLocalRuntime } from "./local-runtime.mjs";
import { resolveDockerExecutable, assertMatchingRuntime, LOCAL_PROJECT } from "./local-docker.mjs";

const docker = resolveDockerExecutable();
function run(args, capture = false) {
  const result = spawnSync(docker, args, {
    encoding: "utf8",
    windowsHide: true,
    stdio: capture ? "pipe" : "inherit",
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw new Error(
      "Operación Docker incompleta. Los servicios permanecen detenidos si ya inició el respaldo.",
    );
  return result.stdout?.trim();
}
async function appListening() {
  return new Promise((done) => {
    const socket = createConnection({ host: "127.0.0.1", port: 8080 });
    socket.setTimeout(1500);
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
    socket.once("timeout", () => {
      socket.destroy();
      done(true);
    });
  });
}
try {
  if (!process.argv[2]) throw new Error("Indique una carpeta NUEVA de respaldo fuera de OneDrive.");
  if (await appListening())
    throw new Error(
      "Detenga primero la aplicación de inventario (puerto 8080). No apague PostgreSQL todavía.",
    );
  const runtime = resolveLocalRuntime();
  const destination = resolve(process.argv[2]);
  if (existsSync(destination) || /OneDrive/i.test(destination))
    throw new Error("El destino debe ser nuevo y estar fuera de OneDrive.");
  const ids = run(
    ["ps", "-aq", "--filter", "label=com.docker.compose.project=" + LOCAL_PROJECT],
    true,
  )
    .split(/\r?\n/)
    .filter(Boolean);
  if (!ids.length) throw new Error("No se encontró la instalación local.");
  const containers = JSON.parse(run(["inspect", ...ids], true));
  assertMatchingRuntime(
    join(runtime, "supabase"),
    containers.map((c) => c.Config.Labels["com.docker.compose.project.working_dir"]).join("\n"),
  );
  const db = containers.find((c) => c.Config.Labels["com.docker.compose.service"] === "db");
  const storage = containers.find(
    (c) => c.Config.Labels["com.docker.compose.service"] === "storage",
  );
  if (!db?.State.Running || !storage)
    throw new Error("PostgreSQL debe estar iniciado para verificar los datos.");
  const image = JSON.parse(run(["image", "inspect", db.Image], true))[0];
  if (
    image.Architecture !== "amd64" ||
    image.Os !== "linux" ||
    !image.RepoTags.includes("supabase/postgres:17.6.1.136")
  )
    throw new Error("Imagen PostgreSQL incompatible con la entrega.");
  const tools = "finesa-tools:fc79fc6-docker";
  run(["image", "inspect", tools], true); // Fail before stopping services if tools were not built.
  mkdirSync(destination, { mode: 0o700 });
  const nonDb = containers.filter((c) => c.Id !== db.Id && c.State.Running).map((c) => c.Id);
  if (nonDb.length) run(["stop", "--time", "90", ...nonDb]);
  const network = Object.keys(db.NetworkSettings.Networks).find((n) =>
    n.startsWith(LOCAL_PROJECT + "_"),
  );
  if (!network) throw new Error("No se encontró la red local.");
  run([
    "run",
    "--rm",
    "--network",
    network,
    "-v",
    join(runtime, "supabase", ".env") + ":/run/secrets/supabase.env:ro",
    "-v",
    destination + ":/backup",
    tools,
    "inventory",
  ]);
  run(["stop", "--time", "90", db.Id]);
  const stopped = JSON.parse(run(["inspect", ...ids], true));
  if (
    stopped.some((c) => c.State.Running) ||
    stopped.find((c) => c.Id === db.Id).State.ExitCode !== 0
  )
    throw new Error("No se confirmó la detención segura.");
  const volume = (container, path) => {
    const mount = container.Mounts.find((m) => m.Destination === path && m.Type === "volume");
    if (!mount?.Name) throw new Error("Falta volumen " + path);
    return mount.Name;
  };
  run([
    "run",
    "--rm",
    "--network",
    "none",
    "-e",
    "POSTGRES_IMAGE_ID=" + db.Image,
    "-v",
    runtime + ":/config:ro",
    "-v",
    destination + ":/backup",
    "-v",
    volume(db, "/var/lib/postgresql/data") + ":/source/db-data:ro",
    "-v",
    volume(db, "/etc/postgresql-custom") + ":/source/db-config:ro",
    "-v",
    volume(storage, "/var/lib/storage") + ":/source/storage-data:ro",
    tools,
    "export-volumes",
  ]);
  console.log(
    "Respaldo listo. Proteja su carpeta con ACL; contiene claves originales. La instalación permanece detenida.",
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
