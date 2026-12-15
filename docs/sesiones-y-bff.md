# Sesiones de navegador y backend privado

El navegador se comunica exclusivamente con el origen HTTPS de la aplicación. Nginx no publica Auth, REST, Realtime ni Storage directamente. Las operaciones pasan por el backend de la aplicación (BFF), que conserva el contexto del usuario y las políticas RLS de PostgreSQL. No se utiliza la clave administrativa para reenviar consultas del navegador.

## Inicio y duración

El ingreso corporativo valida AD y la autorización existente, crea la sesión Auth y registra `ad_sesiones`. La respuesta contiene `{ ok: true }` y una cookie; no contiene JWT, contraseña ni refresh token. Los tokens anteriores de Supabase se eliminan de localStorage y se exige un nuevo ingreso al actualizar esta versión.

En producción la cookie `__Host-finesa-session` es `Secure; HttpOnly; SameSite=Strict; Path=/`, sin `Domain`. Contiene un sobre AES-256-GCM autenticado, con nonce aleatorio y datos adicionales asociados. Su clave se deriva mediante HKDF-SHA256 de la clave privada de servicio, con etiquetas exclusivas de propósito; no se reutiliza directamente la clave para cifrado. No se necesita un nuevo secreto. Rotar la clave privada cierra las sesiones del navegador y requiere coordinar la rotación de Supabase.

Access y refresh tokens solo se descifran en el servidor. La renovación se realiza allí, agrupando solicitudes simultáneas durante 30 segundos y conservando el límite absoluto de ocho horas. El control SQL de las sesiones AD también impone ocho horas desde la autenticación corporativa; renovar el JWT no extiende ese plazo. La autorización se verifica en cada solicitud del BFF y en las funciones del servidor. El cierre revoca la sesión Auth y registra auditoría.

La instalación de desarrollo en localhost permite una cookie HttpOnly con otro nombre sin `Secure`, porque utiliza HTTP local. Esta excepción no se aplica a `DEPLOYMENT_MODE=platform`, que siempre requiere HTTPS para el navegador. Plataforma confirmó HTTP para el microservicio AD: la aplicación acepta exclusivamente las dos direcciones IP, puertos y ruta `/userinfo` aprobados cuando `AD_ALLOW_HTTP_FINESA=true`. No admite HTTP hacia loopback en Plataforma ni hacia otros hosts. La excepción afecta únicamente la conexión saliente al microservicio; las cookies y el portal siguen protegidos por HTTPS. AES cifra la solicitud, pero la respuesta HTTP no posee autenticidad criptográfica y requiere aislamiento de red.

## Rutas

| Ruta                                 | Función                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------- |
| `GET /api/session`                   | Identidad y vencimiento, sin credenciales reutilizables                         |
| `POST /api/session`                  | Cerrar la sesión                                                                |
| `/api/backend/rest/v1/<tabla o rpc>` | Consultas y operaciones con el JWT del usuario y RLS                            |
| `/api/backend/storage/v1/object/...` | Documentos autorizados, validación de cargas y descarga segura                  |
| `GET /api/events`                    | Flujo SSE de invalidaciones de tablas, con Realtime conectado desde el servidor |

El proxy es cerrado: no permite destinos externos elegidos por el cliente, Auth/admin, cabeceras Authorization proporcionadas por el navegador, esquemas privados ni redirecciones del upstream. Las URLs de archivos generadas en servidor se transforman a rutas relativas del BFF. Las cargas de facturas se validan y normalizan antes de enviarlas al almacenamiento. Las descargas usan `Content-Disposition: attachment`, `nosniff` y CSP `sandbox`.

Los cambios siguen llegando en tiempo real: el servidor abre una suscripción Realtime con la credencial del usuario y transmite únicamente el nombre de la tabla que cambió. No transmite filas ni tokens. Cada conexión SSE dura como máximo 50 segundos y vuelve a comprobar autorización y renovación al reconectarse; hay un máximo de ocho conexiones simultáneas por usuario. Se invalidan las consultas al reconectar para recuperar cambios ocurridos durante una interrupción. Nginx debe conservar `X-Accel-Buffering: no` o desactivar buffering en `/api/events`.

## CSRF y CORS

El BFF rechaza `Origin` diferente del origen exacto de la aplicación y `Sec-Fetch-Site` que indique otro sitio, incluso un subdominio. Toda mutación exige además `Origin` y `X-Finesa-Request: 1`; un formulario HTML externo no puede añadir esa cabecera. No se permite CORS externo ni comodines. Las funciones TanStack conservan su middleware CSRF: si faltan cabeceras Fetch Metadata, compara `Origin` o el origen de `Referer` contra `APP_ORIGIN` en Plataforma, nunca contra cabeceras reenviadas elegidas por el cliente ni contra la dirección HTTP privada del contenedor. Si faltan también esos datos, rechaza la solicitud. Las peticiones usan credenciales del mismo origen; la aplicación no necesita publicar una clave ni token Supabase al navegador.

## Operación

Conservar la clave privada fuera del repositorio. No registrar cookies, JWT, cuerpos de autenticación ni enlaces completos de documentos. Mantener un único origen HTTPS y un proxy explícitamente confiable. El diseño inicial admite una instancia de aplicación; si se agregan varias réplicas, utilizar afinidad de sesión o coordinación distribuida de renovación para evitar carreras del refresh token, y revisar el límite distribuido de conexiones SSE.

La cookie HttpOnly reduce el robo de credenciales mediante JavaScript; no reemplaza CSP, saneamiento de documentos, RLS ni protección CSRF. Una inyección en el mismo origen todavía puede actuar mientras la página esté abierta, por lo que esos controles se mantienen conjuntamente.
