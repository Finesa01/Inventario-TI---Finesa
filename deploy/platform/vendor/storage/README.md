# Dependencias de Storage

Estos manifiestos proceden de `supabase/storage-api:v1.98.7`, digest
`sha256:4d72e2a446855a8c5e9c91b5772b39a28e9f492ef032bb30f2bb9e9749efca6f`.
Se conservan las dependencias de producción del fabricante y se retiran scripts
y dependencias de desarrollo. El archivo de bloqueo se generó con el Node y npm
de esa misma imagen. No se recompilan el servicio ni sus migraciones.

Se sustituyen únicamente las versiones vulnerables encontradas el 14-12-2026:
grpc-js 1.14.4 → 1.14.5, propagator-jaeger 2.8.0 → 2.9.0,
brace-expansion 2.1.2 → 2.1.7 y 5.0.x → 5.0.12,
cross-spawn 7.0.6 → 7.1.1, ip-address 10.2.0 → 10.7.4,
systeminformation 5.33.0 → 5.33.16, ws 8.21.1 → 8.23.0,
fast-copy 4.0.2 → 4.1.0, fast-uri 4.2.1 → 4.2.3,
fast-xml-parser 5.7.2 → 5.12.1 y glob 13.0.6 → 13.0.7.
Jaeger incorpora su dependencia core 2.9.0; las otras versiones de
OpenTelemetry permanecen intactas. El parser XML incorpora las dependencias
que declara su nueva versión. No se fuerza ningún cambio de versión mayor
mediante overrides.

Las correcciones están publicadas en los paquetes oficiales del registro npm.
Referencias de los mantenedores:
[gRPC](https://github.com/grpc/grpc-node/releases/tag/%40grpc%2Fgrpc-js%401.14.5),
[OpenTelemetry](https://github.com/open-telemetry/opentelemetry-js),
[brace-expansion](https://github.com/juliangruber/brace-expansion),
[cross-spawn](https://github.com/moxystudio/node-cross-spawn/releases/tag/v7.1.1),
[fast-copy](https://github.com/planttheidea/fast-copy),
[fast-uri](https://github.com/fastify/fast-uri),
[fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser),
[glob](https://github.com/isaacs/node-glob),
[ip-address](https://github.com/beaugunderson/ip-address),
[systeminformation](https://github.com/sebhildebrandt/systeminformation),
[ws](https://github.com/websockets/ws/releases/tag/8.23.0).

`storage.Dockerfile` usa `npm ci --omit=dev --ignore-scripts` y comprueba el árbol
con `npm ls`. La extensión nativa fs-xattr se copia de la imagen original para
mantener exactamente su ABI; los módulos nativos y el contrato inject/extract
de Jaeger se prueban durante la construcción, junto con XML, URI, patrones de
archivos, IPv4/IPv6 y copia profunda. Los paquetes npm/yarn globales se eliminan
de la imagen final. CI vuelve a escanear esa imagen y conserva el SBOM.

## Límites de esta actualización

Se mantienen los avisos medios de OpenTelemetry y de glob/minimatch cuando su
corrección exige salir de los rangos admitidos por el fabricante:

- `CVE-2026-104872` y `CVE-2026-128080`: instrumentaciones de OpenTelemetry en
  versiones `0.x`, algunas fijadas exactamente por `@platformatic/telemetry`.
  Cambiar su minor exige actualizar y validar conjuntamente las SDK y los
  exportadores. El SDK de trazas de Storage solo se activa con
  `TRACING_ENABLED=true` y un endpoint de exportación; mantenerlo desactivado
  mientras se valida una actualización upstream.
- `CVE-2026-118773`, `CVE-2026-137196` y `CVE-2026-144291`: glob. El parche 13.0.7
  corrige uno de los avisos; los restantes requieren 14.x. La copia 10.x de
  rimraf tampoco admite ese salto sin cambiar su contrato.
- `CVE-2026-118764` y `CVE-2026-140006`: minimatch. La corrección 11.x excede las
  dependencias 9.x/10.x de rimraf, glob y `@fastify/otel`.

Estos hallazgos se conservan en los informes y el SBOM, sin excepciones al
escáner. Deben revisarse al actualizar Storage; esta adaptación no equivale a
una versión del fabricante libre de todos los avisos.
