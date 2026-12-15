# Correcciones de ciberseguridad — diciembre de 2026

Esta actualización corrige los hallazgos que dependen del inventario y cambia la frontera de acceso del navegador. El hallazgo SEC-02 permanece parcialmente mitigado porque Plataforma confirmó que el microservicio AD solo admite HTTP. Requiere desplegar conjuntamente código, migraciones y proxy. Copiar únicamente la interfaz no activa los controles del servidor.

## Controles implementados

| Hallazgo                                               | Corrección                                                                                                                                                                                                                                                                                                                                | Evidencia automatizada                                               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| SEC-01: adjuntos activos en el origen de la aplicación | BFF valida bytes y MIME; acepta PDF, PNG y JPEG; recodifica imágenes y rechaza PDF con acciones activas. Descarga obligatoria con CSP sandbox y nosniff, también para archivos históricos. Storage limita formatos/tamaño.                                                                                                                | `adjuntos.test.ts`, `browser-backend.test.ts`, prueba del proxy real |
| SEC-02: respuesta AD por HTTP remoto                   | Plataforma confirmó que el microservicio solo admite HTTP. La excepción exige activación explícita y limita la conexión a dos IP/puerto/ruta internos; se rechazan redirecciones, respuestas inesperadas y otros destinos. LDAPS conserva TLS validado. La autenticidad de la respuesta HTTP sigue pendiente de una mejora del proveedor. | `ad-client.test.ts`, `platform-settings.test.mjs`                    |
| SEC-03: permisos incompletos                           | RLS y RPC comprueban permisos por operación. Estadísticas devuelven agregados del ecosistema, sin abrir acceso a documentos. La URL de un PDF se obtiene con el cliente del usuario, sujeto a Storage RLS.                                                                                                                                | `seguridad-regresiones.test.ts`, `firmas.functions.test.ts`          |
| SEC-04: metadatos y estados editables                  | Guardas del rol efectivo impiden cambios directos de trazabilidad, estado, responsable y campos derivados; las RPC autorizadas conservan sus transacciones.                                                                                                                                                                               | Suite RLS de equipos, actas y compras                                |
| SEC-05: auditoría de aceptación invisible              | Los eventos nuevos registran ecosistema; los históricos se resuelven mediante su acta sin reescribir auditoría inmutable.                                                                                                                                                                                                                 | Regresiones de auditoría por ecosistema                              |
| SEC-06: sesión AD indefinida                           | Autorización SQL y cookie con límite absoluto de ocho horas. Refresh no reinicia el plazo. Deshabilitar el vínculo local bloquea inmediatamente nuevas solicitudes.                                                                                                                                                                       | Pruebas SQL AD y de renovación/caducidad del BFF                     |
| SEC-07: falta de protección de marcos                  | CSP `frame-ancestors 'none'`, `X-Frame-Options: DENY`, CSP con nonce aleatorio por respuesta HTML.                                                                                                                                                                                                                                        | `http-security.test.ts`, prueba TLS/proxy                            |
| SEC-08: colecciones excesivas                          | Zod actualizado, límites previos de arrays, límites reales de cuerpos incluso sin Content-Length, límites de tasa y recursos de contenedores.                                                                                                                                                                                             | `input-limits.test.ts`, BFF y proxy                                  |
| OBS-01: token de acta en texto                         | Solo SHA-256 del token aleatorio de 256 bits. La migración conserva IDs, vencimientos y validez de enlaces emitidos; el hash no funciona como enlace.                                                                                                                                                                                     | `token-migration.test.ts`, `aceptacion-correo.test.ts`               |

## TLS, cabeceras, cookies y CORS

- El punto de entrada HTTPS admite exclusivamente TLS 1.2 y 1.3, con el certificado y CA corporativos. No se deshabilita la validación de certificados.
- HSTS durante un año, `includeSubDomains`, sin precarga pública.
- CSP restringe scripts a recursos propios y nonce impredecible; bloquea scripts en atributos, objetos, bases arbitrarias, formularios externos y marcos externos. Se permite estilo inline para la posición de componentes Radix/gráficos; no se permite JavaScript inline sin nonce ni `unsafe-eval` en producción.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` y Permissions-Policy restrictiva.
- Cookie `__Host-finesa-session`: `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, sin `Domain`. Access/refresh tokens están cifrados con AEAD y solo se descifran en el servidor. Se eliminan tokens heredados de localStorage al cargar la nueva versión.
- CORS usa exclusivamente el `APP_ORIGIN` exacto de cada instalación. No hay `*` ni autorización de otros subdominios. CSRF exige origen y cabecera del BFF en mutaciones, además del middleware del framework.
- Auth, REST, Storage y Realtime no se publican directamente. El BFF usa la credencial del usuario y RLS; nunca convierte consultas del navegador en consultas administrativas.
- La sincronización usa Realtime en el servidor y SSE hacia el navegador; las notificaciones contienen únicamente tablas que deben actualizarse.

Las seis redes corporativas autorizadas se mantienen en `deploy/platform/corporate-networks.json`. Nginx y la aplicación validan el origen observado; solo se confía en la dirección exacta del proxy configurado.

La excepción HTTP del navegador en desarrollo se limita a localhost, con cookie HttpOnly de nombre distinto y sin Secure. En Plataforma el navegador siempre usa HTTPS. La conexión saliente al microservicio AD se permite por HTTP solo al destino exacto aprobado y con `AD_ALLOW_HTTP_FINESA=true`; esta decisión deja riesgo de suplantación de respuesta en la red. AES en la solicitud no autentica la respuesta y el aislamiento de red no sustituye TLS.

## Actualización y validación de Plataforma

1. Preparar respaldo consistente de base, Storage, configuración y claves, siguiendo `despliegue-plataforma.md`.
2. Detener las instancias antiguas y las escrituras. No dejar ejecutándose en paralelo procesos con el código anterior.
3. Aprobar el SHA en GitHub, construir las imágenes de ese SHA y registrar sus identificadores. No reutilizar las imágenes de la auditoría como si incluyeran estas correcciones.
4. Configurar `APP_ORIGIN`, DNS interno, certificado HTTPS, CA y rangos de red. En `app.env`, elegir el endpoint HTTP interno autorizado de AD y activar `AD_ALLOW_HTTP_FINESA=true`; restringir la salida en el firewall a esa IP y puerto. Mantener LDAPS con certificado validado.
5. Ejecutar las migraciones incrementales con el servicio de migración antes de iniciar la aplicación. No editar checksums históricos ni regenerar claves asociadas a los datos.
6. Iniciar y comprobar salud, rechazo de redes/orígenes ajenos y ausencia de puertos internos publicados. Todos los usuarios deben volver a iniciar sesión.
7. Validar con cuentas designadas: administrador y auxiliar con permisos limitados; carga de factura y firma técnica; creación/aceptación de acta; PDF y auditoría. Los correos de prueba se envían solo por decisión del operador, nunca al restaurar.
8. Confirmar en el navegador la cookie protegida, CSP sin violaciones funcionales y actualización de pantallas tras un movimiento. Guardar evidencia y aprobar el cambio.

Las pruebas automáticas usan datos y credenciales sintéticos. No sustituyen la comprobación de DNS, CA, AD, LDAPS, SMTP, correo recibido y rangos VPN en el servidor real. Una cuenta deshabilitada solamente en AD puede conservar autorización hasta el vencimiento máximo; el procedimiento de baja debe suspender también su vínculo en el inventario para efecto inmediato.

## Verificaciones realizadas el 14 de diciembre

- Suite unitaria completa: 399 pruebas aprobadas. Después del ajuste de concurrencia de identidad y CSRF tras el proxy, las cuatro suites afectadas pasaron sus 15 pruebas, incluidas seis regresiones nuevas.
- PostgreSQL/RLS: 98 pruebas aprobadas, incluyendo permisos por operación, estados reservados, sesión AD, tokens, aceptación y conservación de versiones de actas.
- Herramientas de ejecución: 23 pruebas aprobadas. El control de informes de seguridad tiene además 16 pruebas aprobadas en Linux; en Windows pasan 15 y se omite la prueba específica de shell Linux.
- Lint: cero errores y 17 advertencias preexistentes de Fast Refresh.
- TypeScript y compilación de la aplicación: aprobados en Windows; imagen Linux construida y biblioteca de validación de imágenes cargada correctamente.
- Prueba HTTP real de cookies: respuesta sin JWT y cookie protegida; pruebas de cierre, renovación, expiración y sincronización SSE aprobadas.
- Nginx y aplicación real: login y recursos responden, nonce de CSP coincide con scripts de hidratación, sesión anónima no revela credenciales, origen ajeno rechazado y rutas directas de Supabase bloqueadas. La prueba del proxy verifica TLS, cabeceras, límites y redes con cabeceras de IP falsificadas.
- `bun audit`: cero avisos conocidos en el archivo de bloqueo actualizado. Gitleaks: sin secretos detectados en los cambios; historial de 20 commits sin hallazgos después de clasificar las cinco huellas públicas/sintéticas descritas abajo.

Las pruebas locales no activan las correcciones en los procesos antiguos ni habilitan producción. Los resultados de las imágenes, sus avisos residuales y la prueba de restauración se registran en `validacion-docker.md`; el estado de Auth se detalla en `auth-container-hardening.md`.

## Referencias de implementación

GitHub verifica dependencias con `bun audit`, secretos con Gitleaks y las diez imágenes de entrega con Trivy. Conserva todos los avisos en informes saneados y SBOM CycloneDX, sin publicar variables de entorno ni historial de construcción; el control automático bloquea avisos HIGH/CRITICAL con una versión corregida. Los avisos sin corrección y los componentes sin inventario detectable requieren revisión de Plataforma. No se agregan exclusiones globales de vulnerabilidades.

`.gitleaksignore` contiene únicamente cinco huellas históricas comprobadas: cuatro valores públicos del ejemplo original de Supabase y una clave sintética del test de AD. No excluye carpetas ni futuros valores. El escaneo no acredita que las credenciales compartidas fuera de Git sean seguras: Plataforma debe rotar las credenciales de prueba divulgadas y almacenarlas en su gestor de secretos antes de producción.

- [Modelo de sesiones y BFF](sesiones-y-bff.md).
- [Permisos y base de datos](seguridad-base-datos.md).
- [Despliegue y restauración](despliegue-plataforma.md).
- [Actualizaciones desde GitHub](actualizaciones-github.md).
- [CSP con nonce en TanStack, ejemplo oficial](https://github.com/TanStack/router/tree/main/e2e/react-start/csp).
- [Aviso de validación de colecciones Zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
- [Gitleaks: escaneo y huellas de exclusión](https://github.com/gitleaks/gitleaks).
- [Trivy: clasificación y filtrado de avisos](https://trivy.dev/docs/latest/configuration/filtering/).

El resultado de auditoría de dependencias es temporal y debe repetirse al generar cada imagen. Los hallazgos de bibliotecas del sistema requieren evaluar versión, parche, arquitectura y uso real; un conteo global del escáner no equivale a una certificación de ausencia de vulnerabilidades.
