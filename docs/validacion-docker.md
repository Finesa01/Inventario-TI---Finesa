# Validación de la entrega Docker

Fecha: 14 de diciembre de 2026. Base funcional: fc79fc6.

## Resultado comprobado

| Comprobación                       | Resultado                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------- |
| TypeScript                         | Sin errores                                                                                 |
| Lint                               | Sin errores; 17 advertencias existentes de Fast Refresh                                     |
| Pruebas unitarias y PostgreSQL/RLS | 407 pruebas aprobadas, en 39 archivos                                                       |
| Pruebas de scripts                 | 22 pruebas aprobadas                                                                        |
| Compilación de comprobación        | Correcta                                                                                    |
| Imágenes Linux amd64               | Aplicación y herramientas construidas                                                       |
| Instalación vacía                  | PostgreSQL, Auth, REST, Realtime, Storage, imgproxy, gateway, aplicación y Nginx saludables |
| Migraciones repetidas              | Sin duplicación; ledger y checksums conservados                                             |
| HTTPS                              | Aplicación y APIs cliente responden con certificado de prueba validado explícitamente       |
| Restricción de red                 | Rechaza solicitudes desde una dirección no autorizada, incluso con cabeceras falsificadas   |
| Rutas administrativas              | Auth admin, administración Realtime, Meta y MCP bloqueadas desde Nginx                      |
| Persistencia                       | Arranque y recreación de contenedor de aplicación sin perder datos                          |
| Respaldo físico                    | Tres volúmenes, configuración y manifiesto SHA-256 generados tras detener servicios         |
| Restauración                       | Recuentos y huellas de todas las tablas seleccionadas idénticos al respaldo                 |
| Storage restaurado                 | Imagen y archivo PDF sintéticos recuperados byte por byte                                   |
| Protección de restauración         | Rechaza un segundo intento sobre volúmenes con datos                                        |

La restauración utilizó usuarios, roles, vínculo AD, empleado, equipo, acta, elementos
del acta y archivos **sintéticos**, creados en un proyecto independiente. No se trasladó
ni modificó la base real del equipo durante esta verificación.

Se corrigieron durante el ensayo un conflicto de asignación de IP entre contenedores,
la comprobación de salud REST sobre una ruta restringida y la creación prematura de
volúmenes con contenido inicial de la imagen. El procedimiento final reserva volúmenes
vacíos antes de restaurar.

El flujo Linux se incluye en deploy/platform/test-compose.sh y en GitHub Actions.
Las operaciones Docker anteriores se ejecutaron localmente desde Windows con contenedores
Linux; los scripts Bash también se revisaron con bash -n. La ejecución del nuevo job
de GitHub Actions queda pendiente de subir estos cambios al repositorio.

## Preparación de actualizaciones por GitHub

Se configuró el repositorio oficial Finesa01/Inventario-TI---Finesa como origin y se
documentó la actualización por SHA aprobado. Se corrigió la selección de RELEASE_TAG
para que aplicación, herramientas y migraciones usen la misma versión.

La prueba Linux `deploy/platform/test-release-tag.sh` aprobó 20 casos con Docker
simulado: precedencia entorno/archivo, bootstrap, comillas y CRLF, rechazo de valores
inválidos/duplicados e intentos de ejecutar comandos mediante el archivo privado.
También se validó la sintaxis YAML del workflow y su resultado agregado.
No se ejecutó un despliegue de producción mediante GitHub. El repositorio estaba
vacío y la comprobación de escritura fue rechazada para Roddy0823 (HTTP 403).

## Validación que debe realizar Plataforma

Actualización de la política de red (14 de diciembre de 2026): `bun run check`
aprobó 441 pruebas de aplicación y 22 de herramientas, typecheck, lint (17 avisos
existentes, sin errores) y compilación. Dentro de ese conjunto hay 88 pruebas de
redes y proxy: seis CIDR, límites, IPv4 mapped, IP desconocida, cabeceras falsas y
separación de loopback de salud frente a las rutas de negocio.

`test-network-policy.mjs` se ejecutó en Linux, sin red, y comprobó la instalación nueva,
la importación de configuraciones antiguas conservando claves, los ejemplos y los
rangos explícitos de QA. Nginx real, con backends simulados y un certificado de prueba,
rechazó aplicación, firma, archivos, Auth, REST, Storage y Realtime desde un origen
no autorizado y desde loopback, incluso con cabeceras de IP falsas. El acceso desde
una IP de QA autorizada y la salud interna siguieron funcionando. Esta prueba no
sustituye comprobar conectividad desde cada una de las seis redes corporativas.

- DNS, certificado corporativo y restricciones reales de Artemis/VPN desde sus redes.
- Conexión al microservicio AD y login con una cuenta autorizada.
- Bind LDAPS con la cuenta técnica, búsqueda real de usuarios y alta de un auxiliar.
- Conexión, STARTTLS y autenticación del buzón SMTP desde el servidor.
- Envío y aceptación de un acta con destinatario corporativo designado, revisión del PDF
  y sincronización entre sesiones.
- Ensayo y corte final con un respaldo actualizado de los datos reales.

No se utilizaron credenciales corporativas para simular estas verificaciones ni se
enviaron mensajes a empleados durante las pruebas de despliegue.
