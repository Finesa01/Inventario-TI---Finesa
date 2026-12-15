# Observabilidad del inventario con SigNoz

La aplicación envía trazas, métricas y logs estructurados de HTTP y operaciones Supabase desde **Node.js**, mediante OTLP HTTP/protobuf. También puede recopilar estadísticas agregadas de PostgreSQL. No requiere PHP, un agente en el navegador ni publicar puertos adicionales del inventario. La telemetría viene **desactivada** en instalaciones nuevas y solo se inicia cuando se configura un destino y `OTEL_SDK_DISABLED=false`.

## Destinos y requisitos

| Uso                     | URL base OTLP               | Entorno      |
| ----------------------- | --------------------------- | ------------ |
| Producción              | `http://10.160.11.16:4318`  | `production` |
| Prueba local autorizada | `http://172.18.116.29:4318` | `local`      |

Estos son los únicos destinos HTTP admitidos. También se admite una URL base HTTPS válida para un futuro colector con TLS. Debe indicarse únicamente el origen, con barra final opcional: el SDK añade `/v1/traces`, `/v1/metrics` y `/v1/logs`. No utilizar el puerto gRPC 4317 ni incluir esas rutas en la variable base.

Plataforma debe habilitar la **salida TCP 4318** desde el servidor y su red Docker al colector correspondiente, confirmar que recibe OTLP HTTP/protobuf y proporcionar por separado la URL de la interfaz de SigNoz. La dirección OTLP no es la interfaz para consultar gráficos. Con HTTPS, habilitar el puerto configurado y suministrar una cadena de confianza válida; no se desactiva la validación del certificado.

Los destinos HTTP indicados están dentro de la red corporativa, pero su transporte no cifra la telemetría. Limitar su acceso mediante las reglas de red de Plataforma. Ningún cambio de observabilidad abre acceso al inventario, AD o PostgreSQL.

## Activación en Docker Compose

Instalar primero una versión que incluya esta instrumentación, siguiendo [el procedimiento por GitHub](actualizaciones-github.md). Abrir una sesión root con `sudo -i` y situarse en la raíz del checkout del proyecto. Mantener esa sesión para los comandos de esta sección: `finesa.sh` exige UID 0. En una instalación existente, crear el directorio privado antes de recrear el contenedor:

```bash
export FINESA_CONFIG_DIR=/etc/finesa-inventario
install -d -m 0700 -o 1000 -g 1000 "$FINESA_CONFIG_DIR/telemetry"
```

Editar **`$FINESA_CONFIG_DIR/supabase.env`**, fuera del repositorio, manteniendo una sola asignación de cada variable:

```dotenv
OTEL_SDK_DISABLED='false'
OTEL_EXPORTER_OTLP_ENDPOINT='http://10.160.11.16:4318'
OTEL_EXPORTER_OTLP_PROTOCOL='http/protobuf'
OTEL_TRACES_EXPORTER='otlp'
OTEL_METRICS_EXPORTER='otlp'
OTEL_LOGS_EXPORTER='otlp'
OTEL_DB_METRICS_ENABLED='false'
OTEL_EXPORTER_OTLP_TIMEOUT='1000'
OTEL_PROPAGATORS='baggage,tracecontext'
OTEL_SERVICE_NAME='app-inventario'
OTEL_DEPLOYMENT_ENVIRONMENT='production'
OTEL_EXPORTER_OTLP_HEADERS_FILE=''
```

Para la prueba local, cambiar solamente el destino a `http://172.18.116.29:4318` y el entorno a `local`. Conservar `app-inventario` como nombre de servicio y filtrar por entorno para distinguir las pruebas. `OTEL_SERVICE_VERSION` se deriva automáticamente de `RELEASE_TAG` en Compose; no se configura por separado. El servicio se renombró: los eventos anteriores pueden seguir apareciendo en SigNoz bajo el nombre previo.

Desde esa sesión root del servidor, con `FINESA_CONFIG_DIR` definido:

```bash
bash deploy/platform/finesa.sh preflight
bash deploy/platform/finesa.sh compose up -d --no-deps app
```

El preflight valida las opciones y los archivos privados, **sin conectar al colector**. Su éxito no acredita conectividad ni recepción en SigNoz. Cambiar el destino no exige recompilar el JavaScript del navegador; sí exige recrear el contenedor para cargar las nuevas variables. Para desactivar, establecer `OTEL_SDK_DISABLED='true'` y recrear `app` con el mismo procedimiento. Para desactivar una señal concreta, cambiar su exporter a `none`.

## Prueba e instalación local de Windows

Guardar `telemetry.env` en la carpeta privada de configuración local que muestra `iniciar-finesa.cmd`, o en la instalación indicada mediante `FINESA_LOCAL_DIR`. No colocarlo dentro del repositorio. Utilizar las mismas variables de la sección anterior, con estos valores para la prueba:

```dotenv
OTEL_SDK_DISABLED='false'
OTEL_EXPORTER_OTLP_ENDPOINT='http://172.18.116.29:4318'
OTEL_EXPORTER_OTLP_PROTOCOL='http/protobuf'
OTEL_TRACES_EXPORTER='otlp'
OTEL_METRICS_EXPORTER='otlp'
OTEL_LOGS_EXPORTER='otlp'
OTEL_DB_METRICS_ENABLED='false'
OTEL_EXPORTER_OTLP_TIMEOUT='1000'
OTEL_PROPAGATORS='baggage,tracecontext'
OTEL_SERVICE_NAME='app-inventario'
OTEL_DEPLOYMENT_ENVIRONMENT='local'
OTEL_SERVICE_VERSION='signoz-local-test'
```

El inicio local carga ese archivo y prepara la telemetría antes del servidor. Reiniciar la aplicación para aplicar cambios. Si no existe el archivo, no se habilita por ese mecanismo; el entorno local se usa como valor predeterminado cuando falta `OTEL_DEPLOYMENT_ENVIRONMENT` en el archivo.

Para comprobar únicamente la recepción, ejecutar desde la carpeta del proyecto en una sesión nueva de PowerShell:

```powershell
$env:OTEL_SDK_DISABLED = 'false'
$env:OTEL_EXPORTER_OTLP_ENDPOINT = 'http://172.18.116.29:4318'
$env:OTEL_EXPORTER_OTLP_PROTOCOL = 'http/protobuf'
$env:OTEL_TRACES_EXPORTER = 'otlp'
$env:OTEL_METRICS_EXPORTER = 'otlp'
$env:OTEL_LOGS_EXPORTER = 'otlp'
$env:OTEL_EXPORTER_OTLP_TIMEOUT = '1000'
$env:OTEL_SERVICE_NAME = 'app-inventario'
$env:OTEL_DEPLOYMENT_ENVIRONMENT = 'local'
$env:OTEL_SERVICE_VERSION = 'signoz-local-test'
node deploy/platform/telemetry-check.mjs
```

Esta prueba explícita genera tres señales sintéticas; no lee registros del inventario ni envía correo. No inicia la aplicación. En el contenedor ya configurado, el equivalente es:

```bash
bash deploy/platform/finesa.sh compose exec app node .output/telemetry-check.mjs
```

La confirmación indica que el receptor OTLP aceptó la exportación. Verificar después en la interfaz de SigNoz la traza y el log `telemetry.delivery.check`, y la métrica `finesa.telemetry.delivery.check`.

## Credencial opcional del colector

Si Plataforma exige autenticación del receptor, guardar las cabeceras en un archivo JSON, por ejemplo `$FINESA_CONFIG_DIR/telemetry/headers.json`. Debe contener un objeto de nombres y valores de texto, con la cabecera que indique Plataforma. No se presupone que SigNoz requiera una clave en este entorno.

```json
{
  "signoz-access-token": "CONFIGURAR_SOLO_SI_PLATAFORMA_LO_EXIGE"
}
```

Asignar propietario UID/GID 1000 y permisos 0600 al archivo, y configurar:

```dotenv
OTEL_EXPORTER_OTLP_HEADERS_FILE='/run/config/otel-headers/headers.json'
```

Compose monta **solo en la aplicación**, en modo lectura, el directorio privado como `/run/config/otel-headers`. El archivo debe ser JSON regular, sin enlaces, con nombre simple terminado en `.json`, hasta 16 KiB y 16 cabeceras. No se aceptan cabeceras de transporte, nombres duplicados sin distinguir mayúsculas ni caracteres de control. No guardar valores reales en Git, argumentos de construcción, el navegador o `OTEL_EXPORTER_OTLP_HEADERS`.

`init` e `import-config` crean el directorio privado. Al importar se preserva la configuración OTEL existente y se copian los archivos JSON privados; las instalaciones sin configuración previa siguen desactivadas. Los respaldos incluyen este directorio y sus huellas en el manifiesto: contienen secretos y requieren el mismo cuidado que los demás archivos de configuración.

## Qué se registra

- Trazas de servidor por petición, con método, plantilla de ruta y código de respuesta. Las rutas variables se normalizan; los identificadores y los tokens de firma no se exportan.
- La métrica `http.server.request.duration`, en segundos, mide el tiempo hasta crear la respuesta. No mide la descarga completa ni la duración de una conexión SSE.
- Logs estructurados `http.request.completed` y `http.request.error`, correlacionados con la traza. Se incluyen las respuestas 4xx y 5xx; los errores se representan con información genérica, sin stack ni contenido de la excepción.
- Métricas del proceso: memoria residente (`process.memory.usage`, bytes), tiempo de actividad (`process.uptime`, segundos) y fallos de exportación por señal (`finesa.telemetry.export.failures`). Las métricas se exportan cada 30 segundos; las trazas y los logs se agrupan en lotes cada cinco segundos, con colas limitadas.
- Operaciones de los clientes Supabase del servidor y del BFF: trazas hijas de la petición HTTP, logs `db.operation.completed` / `db.operation.error` e histograma `db.client.operation.duration`. Se identifican como `db.system.name=postgresql` y `finesa.db.interface=postgrest`. Las operaciones son lógicas (`REST.GET`, `RPC.POST`, etc.), con nombres de tablas/RPC tomados de un catálogo fijo. La duración termina al recibir las cabeceras e incluye red y gateway; no representa el tiempo puro de ejecución SQL.

Se omiten comprobaciones de salud y recursos estáticos habituales. Las peticiones empiezan una nueva traza de servidor; aunque se registren los propagadores `baggage,tracecontext`, no se incorporan los valores de esas cabeceras enviados por el navegador.

Esta integración no exporta la tabla de auditoría ni sustituye la trazabilidad del inventario. Tampoco captura automáticamente todo `console` ni los archivos de logs de PostgreSQL, Nginx o Supabase. No incluye cuerpos de peticiones/respuestas, filtros URL, documentos, nombres de personas, correos, IP de usuario, cookies, contraseñas, tokens de acceso o enlaces personales completos. La captura opcional de SQL descrita abajo exporta únicamente estructuras validadas con literales ocultos; nunca el texto original. Los errores de operaciones se clasifican por resultado HTTP o transporte, sin exportar el mensaje devuelto por PostgreSQL. Las llamadas internas de Auth/Storage no generan trazas SQL con esta instrumentación. Los metadatos del servicio deben describir el despliegue y nunca contener datos personales.

Los exportadores trabajan con tiempo de espera acotado: 1000 ms por defecto, configurable entre 100 y 10000 ms. El límite incluye resolución DNS, conexión TCP/TLS y transferencia: al vencer se cancela la petición real para evitar conexiones pendientes que impidan cerrar el proceso. La indisponibilidad del colector no debe detener las operaciones del inventario; la telemetría es de mejor esfuerzo y puede perderse durante una interrupción. El estado de salud de la aplicación no depende del colector.

## Estadísticas reales de PostgreSQL

La versión con la migración `20261215190000_telemetria_postgresql_agregada.sql` incorpora `telemetry_database_snapshot()`. Esta RPC devuelve únicamente números y valores `null` sobre la base conectada. Solo puede ejecutarla el servidor con `service_role`; no se publica un puerto PostgreSQL ni se conceden roles amplios de monitorización a los usuarios. Utiliza la conexión interna y el secreto que ya emplea la aplicación. Detalles de permisos y significado de las estadísticas: [seguridad de base de datos](seguridad-base-datos.md#salud-postgresql-para-signoz).

Primero instalar esa versión y aplicar las migraciones. En Windows:

```powershell
node scripts/local.mjs migrate
```

En Linux, el procedimiento de actualización por GitHub ejecuta el servicio `migrate` antes de iniciar `app`. Una imagen antigua sin la migración no puede producir estas estadísticas.

Después establecer `OTEL_DB_METRICS_ENABLED='true'` en `telemetry.env` local o en `supabase.env` de Plataforma, manteniendo `OTEL_METRICS_EXPORTER='otlp'`, y reiniciar/recrear la aplicación. El resto de la instrumentación de operaciones ya funciona con la telemetría general; este indicador controla únicamente el muestreo de estadísticas PostgreSQL.

El servidor consulta una muestra al arrancar y cada 30 segundos, sin solapar llamadas y con plazo HTTP de dos segundos. Los callbacks de métricas solo leen esa muestra en memoria. Ante un fallo, deja de emitir valores anteriores y publica disponibilidad cero; no presenta la ausencia de información como cero conexiones o cero errores. Una muestra de más de 60 segundos también se considera vencida. Un fallo de este muestreo no detiene el inventario.

Buscar `service.name=app-inventario`, el entorno correspondiente y estos nombres en SigNoz:

Estas estadísticas usan métricas propias con prefijo `finesa.postgresql.*`. Consultarlas en el explorador de métricas o en un dashboard personalizado. No completan automáticamente el dashboard PostgreSQL predefinido de SigNoz, que utiliza los nombres del receptor PostgreSQL de OpenTelemetry. Los logs se consultan por su cuerpo (`db.postgresql.snapshot`) y las operaciones por `db.operation.completed` / `db.operation.error`.

| Señal   | Nombre                                                           | Interpretación                                                             |
| ------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Log     | `db.postgresql.snapshot`                                         | Consulta real completada; incluye algunos agregados numéricos.             |
| Log     | `db.postgresql.collection.error`                                 | No fue posible consultar; código genérico sin contenido del error.         |
| Métrica | `finesa.postgresql.collection.success`                           | 1: muestra vigente; 0: fallida o vencida.                                  |
| Métrica | `finesa.postgresql.connections`                                  | Conexiones por estado; `waiting` es un subconjunto de las activas.         |
| Métrica | `finesa.postgresql.database.size`                                | Tamaño en bytes.                                                           |
| Métrica | `finesa.postgresql.transactions`                                 | Estadísticas acumuladas de commits y rollbacks.                            |
| Métrica | `finesa.postgresql.locks` / `finesa.postgresql.deadlocks`        | Bloqueos actuales y deadlocks acumulados, respectivamente.                 |
| Métrica | `finesa.postgresql.blocks` / `finesa.postgresql.cache.hit_ratio` | Bloques leídos/acertados y proporción de aciertos en buffers.              |
| Métrica | `finesa.postgresql.table.rows.estimate`                          | Estimación agregada de filas vivas y muertas; no lee filas del inventario. |

Los valores obtenidos de PostgreSQL se exportan como gauges de la muestra, incluidos los contadores acumulados: pueden disminuir cuando se restablezcan las estadísticas. `finesa.postgresql.stats.reset.time` permite identificar ese restablecimiento. `finesa.postgresql.configuration` indica disponibilidad de estadísticas y medición de I/O. Las mediciones no disponibles se omiten; por ejemplo, no se inventan tiempos de I/O cuando `track_io_timing` está apagado. Los máximos de conexiones pertenecen al clúster completo.

Comprobar una muestra real y su exportación, sin consultar registros de negocio:

```powershell
# Windows: carga la configuración privada sin imprimirla.
node scripts/local.mjs telemetry-check --database
```

```bash
# Linux: desde la sesión root y el checkout descritos arriba.
bash deploy/platform/finesa.sh compose exec app node .output/telemetry-check.mjs --database
```

El modo `--database` carga la clave privada del servidor cuando se ejecuta en el contenedor. La prueba sin ese argumento sigue siendo sintética. Recibir una respuesta OTLP satisfactoria no sustituye comprobar los datos en la interfaz de SigNoz. No es necesario que Docker Desktop alcance directamente el colector durante la prueba Windows: el proceso Node local consulta Supabase por la conexión local existente y envía las métricas al colector.

## Database Calls y consultas SQL: señales diferentes

El panel **APM → app-inventario → Database Calls** de SigNoz requiere el atributo `db.system` en spans que no sean SERVER. La aplicación publica ahora `db.system=postgresql` junto con `db.system.name=postgresql`, con spans CLIENT. Antes solo emitía el nombre de atributo moderno: algunos colectores y paneles no lo reconocen. También se conservan `db.operation`, `db.operation.name`, `db.sql.table` y un resumen seguro en `db.query.summary`, por ejemplo `REST.GET equipos`. Esta corrección afecta a nuevas peticiones; no modifica trazas históricas.

Estos spans representan la operación observada a través de PostgREST. El SQL generado por PostgREST no está disponible en la petición HTTP, por lo que no se inventa un `SELECT` para llenar `db.statement`. La tabla predefinida **Top DB Statements** puede exigir `db.statement` y `db.name`, además de estar basada en trazas; por eso no equivale al panel de llamadas ni a los logs SQL siguientes. Para las operaciones usar el nombre del span o `db.query.summary` como agrupación.

### Captura opcional de consultas reales

La migración `20261215200000_telemetria_consultas_postgresql.sql` incorpora `telemetry_query_snapshot()`, solo ejecutable por el servidor. Lee `pg_stat_statements` de PostgreSQL 17 si la extensión ya está habilitada. No instala extensiones, no reinicia PostgreSQL, no resetea estadísticas y no activa `log_statement=all`. Si no está disponible, informa esa condición sin simular valores.

Para habilitarla después de aplicar la migración, en la configuración privada de telemetría:

```dotenv
OTEL_DB_QUERIES_ENABLED=true
OTEL_LOGS_EXPORTER=otlp
OTEL_METRICS_EXPORTER=otlp
```

Reiniciar/recrear la aplicación y comprobar desde Windows:

```powershell
node scripts/local.mjs telemetry-check --queries
```

En Linux:

```bash
bash deploy/platform/finesa.sh compose exec app node .output/telemetry-check.mjs --queries
```

Cada 30 segundos lee como máximo las 20 consultas de mayor tiempo total acumulado, de la base actual y de los roles `authenticated`/`service_role`. Agrega ambos roles por identificador de consulta, sin identificar usuarios. Solo incluye consultas principales; no representa cada instrucción dentro de funciones o triggers. `rows` corresponde a las filas reportadas por PostgreSQL y puede ser una sola fila JSON agregada por PostgREST. El primer muestreo incluye acumulados anteriores a activar esta opción: no presentarlos como movimientos nuevos.

Antes de exportar, un analizador elimina comentarios, oculta literales y parámetros y admite únicamente identificadores de un catálogo estático del esquema más nombres técnicos conocidos. Descarta consultas sensibles, ambiguas, demasiado largas o con identificadores desconocidos. No convierte una consulta rechazada en SQL ficticio. El catálogo se regenera solo tras revisar cambios de esquema, con `node scripts/generate-query-identifiers.mjs`. Los límites son 16 KiB de entrada y 8 KiB redactados por consulta; el texto nunca forma parte de las etiquetas de métricas.

Buscar en **Logs** el cuerpo `db.postgresql.query.summary`, con recurso `service.name=app-inventario` y `deployment.environment.name=local` para esta prueba. El campo `db.query.text` (también `db.statement` por compatibilidad) contiene la estructura SQL redactada. `db.query.id` permite relacionarla con estas métricas:

| Métrica                                           | Significado                                                |
| ------------------------------------------------- | ---------------------------------------------------------- |
| `finesa.postgresql.query.calls`                   | Ejecuciones acumuladas por consulta.                       |
| `finesa.postgresql.query.execution.time`          | Tiempo total acumulado, segundos.                          |
| `finesa.postgresql.query.execution.mean` / `.max` | Tiempo medio/máximo, segundos.                             |
| `finesa.postgresql.query.rows`                    | Filas acumuladas reportadas por PostgreSQL.                |
| `finesa.postgresql.query.visible` / `.omitted`    | Entradas publicadas/descartadas en la muestra actual.      |
| `finesa.postgresql.query.collection.success`      | 1 si hay una muestra vigente con estadísticas disponibles. |

Son gauges de estadísticas acumuladas, no contadores incrementados por el muestreador; pueden disminuir tras un reinicio de estadísticas o la expulsión de una entrada. Los logs incluyen `finesa.db.stats_since` y `finesa.db.stats_reset` cuando PostgreSQL los aporta. Se emite un resumen inicial y otro cuando cambian los acumulados, sin repetir consultas sin cambios. No se fabrican spans de ejecución para estas estadísticas: no se conoce la hora ni la duración individual de cada ejecución ni su relación con una petición HTTP.

Si Plataforma sigue viendo vacía la base de datos:

1. Elegir el servicio `app-inventario`, entorno `local` y un intervalo que incluya actividad posterior al reinicio. Generar nuevas lecturas navegando por Equipos/Empleados.
2. En Traces verificar `db.system=postgresql`, tipo CLIENT y un nombre como `REST.GET equipos`; después revisar Database Calls. Si el atributo llega pero no el panel, revisar versión/configuración del colector y los procesadores de métricas de spans de SigNoz.
3. En Logs buscar `db.postgresql.snapshot` y `db.postgresql.query.summary`. En Metrics buscar literalmente `finesa.postgresql.connections` y `finesa.postgresql.query.calls`; son métricas personalizadas, no las `postgresql.*` del receptor PostgreSQL oficial.
4. Confirmar pipelines OTLP para trazas, métricas **y** logs. Que `/v1/metrics` acepte un lote no acredita recepción de trazas ni su representación en un dashboard.
5. El puerto `4318` es de ingestión, no de la interfaz web. La revisión visual la debe realizar Plataforma en su URL del panel. Las pruebas CLI confirman la aceptación OTLP, no la visualización final.

## Validación y operación

1. Confirmar la regla de salida y el receptor OTLP desde el servidor definitivo. No confundir una conexión TCP exitosa con recepción válida de las tres señales.
2. Activar primero el entorno `local`, ejecutar una navegación controlada y consultar SigNoz por `service.name=app-inventario`, `deployment.environment.name=local` y `service.version` correspondiente a la versión desplegada.
3. Verificar una traza, su log correlacionado y la métrica de duración. Comprobar que aparecen las plantillas de ruta y que no contienen datos personales o credenciales.
4. Desactivar temporalmente la exportación y confirmar que la aplicación continúa funcionando. La auditoría de negocio permanece en PostgreSQL durante ambas pruebas.
5. Plataforma definirá retención, control de acceso a SigNoz, alertas, capacidad y el responsable de revisar pérdidas de recepción.

Pruebas de configuración reproducibles desde el repositorio:

```bash
node --test scripts/telemetry-config.test.mjs
# Opcional: valida init/import/preflight en Linux sin red y con datos sintéticos.
# Requiere una imagen de herramientas ya construida; no modifica la instalación.
RUN_TELEMETRY_DOCKER_TESTS=1 TELEMETRY_TEST_IMAGE=finesa-tools:ETIQUETA \
  node --test scripts/telemetry-config.test.mjs
```

El ensayo de configuración verificó `init`, importación y preflight dentro de un contenedor sin red, incluidos los permisos privados y la conservación de opciones OTEL. En las pruebas del 15 de diciembre de 2026:

- TypeScript y ESLint terminaron sin errores; permanecen 17 advertencias previas de Fast Refresh. Pasaron 454 pruebas unitarias y 52 pruebas de runtime; dos pruebas opcionales se omitieron en la ejecución general. La integración de configuración en Linux se ejecutó por separado y pasó. Las siete pruebas de runtime de telemetría cubren entrega de las tres señales, desactivación, vaciado de varios lotes, colector silencioso, DNS detenido y transferencia continua.
- La conexión TCP desde el equipo de desarrollo hacia `10.160.11.16:4318` agotó el tiempo de espera de cuatro segundos.
- El destino de prueba `172.18.116.29:4318` aceptó la conexión TCP en 13 ms. `telemetry-check.mjs` confirmó que el receptor aceptó las tres señales: trazas, métricas y logs, con el nombre anterior de servicio `app-iv4-prd`, entorno `local`, versión `signoz-local-test` y timeout de 1000 ms. Este resultado corresponde a la prueba realizada antes del cambio de nombre a `app-inventario`.
- Se compiló y reinició la aplicación local con `telemetry.env` dirigido al receptor de prueba, entorno `local` y versión `signoz-local-validation`. La página de acceso y `/health/ready` respondieron HTTP 200 en el puerto 8080.
- La imagen Docker se construyó correctamente. En un contenedor aislado sin red externa, una petición a la aplicación compilada produjo una traza HTTP, su log y la métrica de duración en un receptor de prueba. Esto valida la instrumentación incluida en la imagen.
- Desde la red `bridge` de Docker Desktop, la conexión TCP al receptor `172.18.116.29:4318` agotó el límite de dos segundos. La recepción comprobada desde Windows no acredita conectividad desde Docker: Plataforma debe permitir la ruta y salida de los contenedores al receptor.
- La comprobación de entrega desde Docker, ante ese fallo de red, terminó con código 1 y un mensaje controlado. El timeout cancela las conexiones pendientes; el comando no queda esperando al cierre TCP del sistema operativo.
- No se verificó su visualización en la interfaz de SigNoz. Tampoco se acreditó recepción desde el servidor de producción: Plataforma debe realizar esa prueba desde el despliegue definitivo.
- Tras añadir la monitorización de base de datos, se aplicó únicamente la nueva migración en la instalación local. La prueba `telemetry-check --database` confirmó una consulta real de PostgreSQL y la aceptación OTLP de 29 valores disponibles, con servicio `app-inventario`. El muestreo local quedó activado. No se habilitó el registro de consultas SQL ni se cambiaron filas del inventario.
- La validación posterior de esta ampliación pasó TypeScript, ESLint, 488 pruebas unitarias, 57 pruebas de runtime y nueve pruebas SQL de permisos y estadísticas; dos pruebas opcionales de runtime se omitieron. Las nueve pruebas de configuración, incluida la integración Linux, pasaron por separado. Se reconstruyeron correctamente la aplicación local y la imagen Docker.
- En la corrección posterior de visibilidad de Database Calls se añadió compatibilidad `db.system`, y se activó localmente la captura SQL redactada con versión de servicio `signoz-local-db-queries`. `telemetry-check --queries` confirmó aceptación OTLP de logs y estadísticas de ocho consultas reales; doce entradas de las veinte candidatas se omitieron por validación. Una lectura HEAD real de Equipos respondió HTTP 200 y su traza con `db.system=postgresql` también fue aceptada. Estas comprobaciones no acreditan todavía la visualización en el panel de Plataforma.
- Para esa corrección pasaron 79 pruebas unitarias de instrumentación, 75 pruebas de runtime (dos opcionales omitidas) y 18 pruebas SQL de salud/consultas. TypeScript y ESLint no reportaron errores. La aplicación local se recompiló y reinició, con `/health/ready` HTTP 200. En el ensayo de vaciado de lotes se usa el timeout de producción de un segundo para evitar que la carga simultánea de compilación invalide una prueba de concurrencia; las pruebas específicas de timeout conservan el límite corto.
- Pasaron también las ocho pruebas de configuración con importación y preflight Linux sin red, incluida la conservación de `OTEL_DB_QUERIES_ENABLED`. Se construyó la imagen Docker actualizada y una petición a la aplicación compilada exportó traza, log y duración a un receptor de prueba aislado. Esto no resuelve ni acredita la conectividad del contenedor al colector corporativo.

Si el arranque rechaza la configuración, revisar primero destino base, protocolo `http/protobuf`, exporters `otlp`/`none`, timeout y permisos del archivo privado. No configurar destinos, cabeceras, protocolo o timeout diferentes mediante variables `OTEL_EXPORTER_OTLP_TRACES_*`, `OTEL_EXPORTER_OTLP_METRICS_*` u `OTEL_EXPORTER_OTLP_LOGS_*`: la aplicación exige las opciones comunes. No compartir salidas completas de `docker inspect` o `docker compose config`, que pueden mostrar otros secretos del despliegue.

## Referencias oficiales

- [OpenTelemetry: instrumentación de Node.js](https://opentelemetry.io/docs/languages/js/getting-started/nodejs/).
- [OpenTelemetry: exportadores de trazas, métricas y logs](https://opentelemetry.io/docs/languages/js/exporters/).
- [SigNoz: recepción de telemetría en instalaciones propias](https://signoz.io/docs/ingestion/self-hosted/overview/).
- [OpenTelemetry: métricas de operaciones de base de datos](https://opentelemetry.io/docs/specs/semconv/db/database-metrics/).
- [SigNoz: integración PostgreSQL y dashboard predefinido](https://signoz.io/docs/integrations/postgresql/).
- [SigNoz: atributos requeridos por Database Calls](https://signoz.io/docs/apm-and-distributed-tracing/database-calls/).
- [PostgreSQL 17: pg_stat_statements y límites de normalización](https://www.postgresql.org/docs/17/pgstatstatements.html).
