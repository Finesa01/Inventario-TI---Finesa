# Aceptación de actas por correo

El botón **Crear acta y enviar por correo** registra el acta, asocia la firma del técnico y envía un PDF pendiente al correo del empleado. El correo debe pertenecer exactamente a **@finesa.com.co**. Si falta, configure la ficha del empleado antes de crear el acta. La validación también se aplica a los préstamos de contingencia y a la base de datos.

El empleado abre **Revisar y aceptar acta**, revisa el mismo documento adjunto, marca su conformidad y pulsa **Aceptar y firmar**. No necesita PIN ni dibujar una firma. Abrir el enlace o responder el correo no constituye aceptación. La posesión del enlace autoriza la aceptación; no se debe compartir. El vínculo vence a las 72 horas.

La aceptación genera un PDF definitivo con correo, declaración, fecha, hora, IP observada, navegador, firma técnica y huella del PDF enviado. Los movimientos de inventario se confirman una sola vez. Las actas históricas firmadas se conservan.

## Envío y recuperación

En el detalle del acta se muestran destinatario, estado, fecha, vencimiento y error. El estado «Aceptado por el servidor de correo» confirma la respuesta SMTP, no la entrega en la bandeja del destinatario. El personal con permiso de firmas puede reenviar. Cada reenvío invalida los enlaces anteriores; también los invalidan los cambios de contenido, destinatario y anulación.

Si falla el envío, el acta permanece pendiente. No cree otra: reintente desde su detalle. Los fallos transitorios reciben hasta tres intentos; un resultado incierto no se repite automáticamente. El tiempo máximo de inactividad de la conexión SMTP es de 60 segundos. Tras un reinicio, un proceso interrumpido aparece como error o incierto después de cinco minutos, dando margen a los reintentos y a la preparación del PDF. Revise si llegó el mensaje antes de reenviar.

Los enlaces anteriores a esta actualización quedan revocados. Las actas pendientes requieren un envío explícito; la migración no envía correos masivos.

## Configuración privada

En la carpeta de instalación resuelta por FINESA_LOCAL_DIR (normalmente bajo LocalAppData/FinesaInventario), crear **smtp.env** con ACTAS_SMTP_HOST=smtp.office365.com, ACTAS_SMTP_NAME=finesa-inventario.local y ACTAS_SMTP_PASSWORD asignada al secreto del buzón. No guardar el archivo en Git ni OneDrive. Sus permisos deben limitarse al usuario del servicio, SYSTEM y administradores. En el despliegue de Plataforma, estas variables se configuran en el archivo privado **app.env**, montado como solo lectura en el contenedor.

ACTAS_SMTP_HOST selecciona el servidor de destino; su valor predeterminado es **smtp.office365.com**. ACTAS_SMTP_NAME establece la identidad que el cliente anuncia en EHLO/HELO y usa **finesa-inventario.local** cuando no se configura. Plataforma puede sustituirla por el nombre DNS aprobado del servidor del inventario. Esta identidad evita depender del nombre automático del proceso o contenedor; no cambia el destinatario, el servidor SMTP ni la URL de los enlaces de firma. Reinicie la aplicación después de modificar estos valores.

El remitente y usuario son **notificaciones@finesa.com.co**. La conexión utiliza TCP 587, STARTTLS obligatorio, TLS 1.2 o superior y validación de certificado. El iniciador carga estos secretos solo al servir la aplicación, no durante la compilación. No se modifica el SMTP de recuperación de Supabase/Mailpit.

Para comprobar conexión y autenticación, ejecutar **node scripts/check-smtp.mjs**. Con **--send-test** envía una prueba al mismo buzón de notificaciones, sin crear actas. Si Microsoft rechaza la autenticación, revisar el buzón y SMTP AUTH; no se cambia de servidor ni se deshabilita TLS automáticamente.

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
