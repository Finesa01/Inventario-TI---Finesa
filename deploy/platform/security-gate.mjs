import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function actionableFindings(report) {
  return (report.Results || []).flatMap((result) =>
    (result.Vulnerabilities || [])
      .filter((item) => ["HIGH", "CRITICAL"].includes(item.Severity) && item.FixedVersion?.trim())
      .map((item) => ({
        target: result.Target,
        id: item.VulnerabilityID,
        package: item.PkgName,
        installed: item.InstalledVersion,
        fixed: item.FixedVersion,
        severity: item.Severity,
      })),
  );
}

export function expectedImages(tag = "fc79fc6-docker") {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(tag))
    throw new Error("RELEASE_TAG no es una etiqueta Docker válida.");
  return [
    "inventario",
    "tools",
    "proxy",
    "postgres",
    "auth",
    "realtime",
    "storage",
    "gateway",
    "imgproxy",
  ]
    .map((name) => `finesa-${name}:${tag}`)
    .concat("postgrest/postgrest:v14.18");
}

export function reportName(image) {
  return image.replaceAll("/", "_").replaceAll(":", "_");
}

function validateReport(report) {
  if (
    !report ||
    !/^sha256:[a-f0-9]{64}$/.test(report.Metadata?.ImageID || "") ||
    typeof report.ArtifactName !== "string" ||
    report.ArtifactType !== "container_image" ||
    (report.Results !== undefined && !Array.isArray(report.Results))
  )
    throw new Error("Informe Trivy incompleto o inválido.");
  for (const result of report.Results || []) {
    if (
      !result ||
      typeof result.Target !== "string" ||
      (result.Packages !== undefined && !Array.isArray(result.Packages)) ||
      (result.Vulnerabilities !== undefined && !Array.isArray(result.Vulnerabilities))
    )
      throw new Error("Resultados Trivy incompletos o inválidos.");
    for (const item of result.Vulnerabilities || []) {
      if (
        !item ||
        typeof item.VulnerabilityID !== "string" ||
        !["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(item.Severity) ||
        (item.FixedVersion !== undefined && typeof item.FixedVersion !== "string")
      )
        throw new Error("Aviso Trivy incompleto o inválido.");
    }
  }
}

// ImageConfig contains ENV, labels and build history, even with --scanners vuln.
// Publish only vulnerability/package evidence; never publish that configuration.
export function sanitizedReport(report) {
  validateReport(report);
  return {
    SchemaVersion: report.SchemaVersion,
    Trivy: { Version: report.Trivy?.Version },
    CreatedAt: report.CreatedAt,
    ArtifactName: report.ArtifactName,
    ArtifactType: report.ArtifactType,
    Metadata: {
      ImageID: report.Metadata.ImageID,
      Size: report.Metadata.Size,
      OS: report.Metadata.OS,
    },
    Results: report.Results?.map((result) => ({
      Target: result.Target,
      Class: result.Class,
      Type: result.Type,
      Packages: result.Packages,
      Vulnerabilities: result.Vulnerabilities,
    })),
  };
}

export function checkReports(dir, tag = "fc79fc6-docker") {
  const images = expectedImages(tag);
  const expected = images.map((image) => `${reportName(image)}.json`).sort();
  const reports = readdirSync(dir)
    .filter((file) => file.endsWith(".json") && !file.endsWith(".cdx.json"))
    .sort();
  if (JSON.stringify(reports) !== JSON.stringify(expected))
    throw new Error("Faltan informes de las diez imágenes de entrega o hay informes ajenos.");
  let total = 0;
  for (const image of images) {
    const name = reportName(image);
    const file = `${name}.json`;
    const report = JSON.parse(readFileSync(join(dir, file), "utf8"));
    validateReport(report);
    const imageId = readFileSync(join(dir, `${name}.image-id.txt`), "utf8").trim();
    if (report.ArtifactName !== image || report.Metadata.ImageID !== imageId)
      throw new Error(`El informe no corresponde a la imagen construida: ${file}`);
    const sbom = JSON.parse(readFileSync(join(dir, `${name}.cdx.json`), "utf8"));
    if (sbom?.bomFormat !== "CycloneDX" || typeof sbom.specVersion !== "string")
      throw new Error(`SBOM incompleto o inválido: ${name}`);
    const packageCount = (report.Results || []).reduce(
      (count, result) => count + (result.Packages?.length || 0),
      0,
    );
    if (!packageCount && image !== "postgrest/postgrest:v14.18")
      throw new Error(`El escáner no generó inventario de paquetes: ${file}`);
    // This pinned upstream Haskell binary has no package inventory supported by
    // Trivy. Keep the explicit coverage warning, without exempting other images.
    if (!packageCount)
      console.warn(
        `Cobertura limitada: sin inventario de paquetes en ${report.ArtifactName}. Revisión del proveedor requerida.`,
      );
    const findings = actionableFindings(report);
    total += findings.length;
    console.log(JSON.stringify({ image: report.ArtifactName, actionable: findings }));
  }
  return total;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === "--sanitize") {
      const report = JSON.parse(readFileSync(process.argv[3], "utf8"));
      writeFileSync(process.argv[4], JSON.stringify(sanitizedReport(report)) + "\n", {
        mode: 0o600,
      });
    } else {
      const total = checkReports(process.argv[2], process.env.RELEASE_TAG || "fc79fc6-docker");
      if (total) {
        console.error(
          `${total} avisos altos/críticos con versión corregida. Entrega bloqueada; revisar los informes sin ocultar hallazgos.`,
        );
        process.exitCode = 1;
      }
    }
  } catch {
    // JSON parse errors may quote input. Do not print potentially sensitive data.
    console.error(
      "Escaneo incompleto o inválido; entrega bloqueada. Revise los informes e IDs de las diez imágenes y sus SBOM.",
    );
    process.exitCode = 1;
  }
}
