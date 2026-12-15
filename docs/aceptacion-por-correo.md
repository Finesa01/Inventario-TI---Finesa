# Aceptación de actas por correo

El botón **Crear acta y enviar por correo** registra el acta, asocia la firma del técnico y persiste la solicitud de envío antes de responder al navegador. La generación del PDF pendiente y su envío al correo del empleado continúan en segundo plano en el servidor, sin mantener abierta la petición HTTP. La aplicación abre el detalle con el mensaje «Acta creada; el envío continúa en su detalle» y permite seguir trabajando. El correo debe pertenecer exactamente a **@finesa.com.co**. Si falta, configure la ficha del empleado antes de crear el acta. La validación también se aplica a los préstamos de contingencia y a la base de datos.

El empleado abre **Revisar y aceptar acta**, revisa el mismo documento adjunto, marca su conformidad y pulsa **Aceptar y firmar**. No necesita PIN ni dibujar una firma. Abrir el enlace o responder el correo no constituye aceptación. La posesión del enlace autoriza la aceptación; no se debe compartir. El vínculo vence a las 72 horas.

La aceptación genera un PDF definitivo con correo, declaración, fecha, hora, IP observada, navegador, firma técnica y huella del PDF enviado. Los movimientos de inventario se confirman una sola vez. Las actas históricas firmadas se conservan.

## Envío y recuperación

En el detalle del acta se muestran destinatario, estado, fase, número de intento, última actualización, vencimiento y error. La consulta periódica actualiza el progreso sin bloquear el uso del sistema. El estado «Aceptado por el servidor de correo» confirma la respuesta SMTP, no la entrega en la bandeja del destinatario. El personal con permiso de firmas puede reenviar. Cada reenvío invalida los enlaces anteriores; también los invalidan los cambios de contenido, destinatario y anulación.

Si falla el envío, el acta permanece pendiente. No cree otra: reintente desde su detalle. Los fallos transitorios permiten hasta **tres intentos SMTP de 30 segundos cada uno**, dentro de un **plazo global de 120 segundos** para preparar y enviar el documento. El límite de cada intento abarca conexión, autenticación, transferencia y confirmación, y al vencer se cierra la conexión SMTP. Los reintentos conservan la misma solicitud, enlace, PDF y Message-ID. Un resultado incierto no se repite automáticamente: compruebe si llegó el mensaje antes de solicitar otro envío.

Las solicitudes y su progreso quedan registrados en la base de datos. Al consultar el detalle, una solicitud que siga en «Preparando correo» o «Enviando» después de **tres minutos desde su creación** se recupera como interrumpida y ese resultado se persiste. Si estaba preparando el documento queda en error; si ya había comenzado el envío SMTP queda como **resultado por confirmar**, aunque la última fase guardada no alcance a indicar una transferencia. Esto evita asumir que un correo no llegó cuando el proceso perdió la confirmación.

El token original del enlace permanece únicamente en memoria durante el trabajo; la base de datos conserva su hash. Por esta razón, tras reiniciar el servidor **no se reanuda automáticamente** una solicitud interrumpida. Después de revisar su resultado, el reenvío manual desde el detalle crea una nueva solicitud y un nuevo enlace para la **misma acta**, sin duplicarla. Si se pierde una respuesta HTTP, la interfaz conserva el identificador de solicitud para consultar o repetir la operación sin generar otro envío inadvertidamente.

Las actas pendientes sin envío confirmado pueden enviarse desde su detalle. La migración no envía correos masivos ni modifica los documentos históricos firmados.

## Configuración privada

En la carpeta de instalación resuelta por FINESA_LOCAL_DIR (normalmente bajo LocalAppData/FinesaInventario), crear **smtp.env** con ACTAS_SMTP_HOST=smtp-mail.outlook.com, ACTAS_SMTP_USER=automatizacionti@finesa.com.co y ACTAS_SMTP_PASSWORD asignada al secreto del buzón. No guardar el archivo en Git ni OneDrive. Sus permisos deben limitarse al usuario del servicio, SYSTEM y administradores. En el despliegue de Plataforma, estas variables se configuran en el archivo privado **app.env**, montado como solo lectura en el contenedor.

ACTAS_SMTP_HOST selecciona el servidor de destino; su valor predeterminado es **smtp-mail.outlook.com**. Se conserva el puerto 587 y STARTTLS obligatorio. La conexión usa el resolvedor IPv4 del sistema operativo, sin fijar direcciones IP ni utilizar la selección DNS interna de Nodemailer. El nombre SMTP configurado se conserva para validar el certificado al negociar STARTTLS. ACTAS_SMTP_NAME permite especificar opcionalmente la identidad EHLO/HELO; si se omite, se usa la identidad automática de la biblioteca. Reinicie la aplicación después de modificar estos valores.

ACTAS_SMTP_USER define tanto el usuario de autenticación como el remitente; por defecto es **automatizacionti@finesa.com.co** y debe ser un buzón válido del dominio corporativo. Para cambiarlo, actualizar usuario y contraseña juntos en la configuración privada y reiniciar la aplicación. La conexión utiliza TCP 587, STARTTLS obligatorio, TLS 1.2 o superior y validación de certificado. El iniciador carga estos secretos solo al servir la aplicación, no durante la compilación. No se modifica el SMTP de recuperación de Supabase/Mailpit.

Para comprobar conexión y autenticación, ejecutar **node scripts/check-smtp.mjs**. Con **--send-test** envía una prueba al mismo buzón configurado, sin crear actas. Si Microsoft rechaza la autenticación, revisar el buzón y SMTP AUTH; no se cambia de servidor ni se deshabilita TLS automáticamente.

Agregar **--diagnose** muestra las fases, el tiempo transcurrido, las IP y puertos de la conexión TCP y la confirmación de TLS, sin comandos de autenticación, respuestas SMTP ni contenido del correo. Ante un tiempo límite, distingue `CONNECT_TIMEOUT`, `GREETING_TIMEOUT`, `UPGRADE_TIMEOUT` o `SOCKET_TIMEOUT` cuando Nodemailer lo informa. La confirmación TLS observa un evento interno de la versión instalada; su ausencia por sí sola no prueba que TLS haya fallado. La prueba de envío utiliza una sola conexión: no abre una sesión adicional de verificación antes de enviar. Ante un error, se informa su código controlado y la última fase alcanzada. Conservar estas salidas de diagnóstico fuera del repositorio y de carpetas sincronizadas.

Nodemailer puede envolver un error del sistema en **ESOCKET**. Se conserva `originalCode` únicamente cuando pertenece a la lista de códigos permitidos: por ejemplo, **ECONNRESET** identifica un corte de conexión, mientras **CERT_HAS_EXPIRED** identifica un certificado vencido y no se reintenta como fallo transitorio. El corte no identifica por sí solo qué equipo o servicio lo produjo. Para localizarlo, correlacionar la hora de la prueba con los registros de conexión del equipo, la salida SMTP y Microsoft; una prueba exitosa aislada no confirma que la intermitencia desapareció.

## Redes autorizadas

En **lan.json**, configurar allowedNetworks con:

- artemis: 172.18.150.0/23
- artemis_II: 172.18.126.0/23
- vps: 10.10.70.0/24, 10.10.40.0/24, 10.10.60.0/24, 10.10.50.0/24

La misma lista protege la aplicación y los enlaces de firma. En producción, Nginx aplica
la restricción también a archivos y API de Supabase; ninguna otra red privada está
autorizada por defecto. La VPN debe conservar una IP de estos rangos hasta el proxy.
Consultar la [configuración de Plataforma](despliegue-plataforma.md), incluida la
actualización de instalaciones existentes. Las comprobaciones de salud internas no
habilitan acceso al inventario desde otras redes.

signatureOrigin debe apuntar a la dirección vigente del servidor, puerto 8080. En esta instalación se comprobó **http://172.18.150.167:8080**. El servidor debe permanecer encendido y accesible desde cada red. El sistema rechaza enlaces con una IP anterior y conexiones de otros segmentos, aunque declaren cabeceras de IP interna.

Actualizar la regla **Finesa-Firmas-LAN** desde PowerShell con privilegios de administrador, ejecutando el script **scripts/repair-signature-firewall.ps1 -LocalAddress 172.18.150.167**. El script conserva protocolo y puerto, y limita las direcciones remotas a las seis redes autorizadas. Ajuste la IP si cambia. Los routers y la VPN deben proporcionar conectividad: la configuración de la aplicación no crea rutas entre redes.

## Actualización

Respaldar la base de datos y aplicar la nueva migración mediante **node scripts/local.mjs migrate**. Compilar con **node scripts/local.mjs build** y reiniciar la aplicación. Verificar el detalle de una acta pendiente y realizar una prueba de entrega y aceptación con datos controlados. La migración conserva los documentos ya firmados.
