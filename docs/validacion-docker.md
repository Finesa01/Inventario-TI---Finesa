# Validación de la entrega Docker

Fecha: 14 de diciembre de 2026. Revisión de seguridad posterior a a384a55.

## Validación del endurecimiento actual

Las comprobaciones de aplicación, SQL, permisos y sesiones de esta revisión se
documentan en [correcciones-ciberseguridad.md](correcciones-ciberseguridad.md).
Los controles de contenedores se describen en
[seguridad-contenedores.md](seguridad-contenedores.md).

| Comprobación actual               | Resultado                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Configuración de producción       | Admite solo AD HTTP hacia IP/puerto/ruta aprobados con activación explícita; rechaza LDAP sin TLS; 2 pruebas aprobadas    |
| Comprobación completa             | TypeScript y compilación correctos; 507 pruebas en 50 archivos y 38 comprobaciones de scripts aprobadas; lint sin errores |
| Etiquetas de versión              | 20 casos de resolución de RELEASE_TAG aprobados en Linux                                                                  |
| Nginx real con upstream sintético | TLS1.2/1.3, rechazo TLS obsoleto, HSTS, CSP nonce, cookies, CORS, redes, cabeceras falsas, descarga y límites comprobados |
| Aplicación SSR compilada en Linux | Login 200, scripts con nonce coincidente, assets 200 y sesión anónima sin tokens                                          |
| BFF y entrada HTTPS               | API directa Supabase 404; origen externo y red no autorizada 403                                                          |
| Dependencia nativa                | Sharp 0.35.6 carga correctamente sobre Node 24.24.0 en Linux amd64                                                        |
| Servicios reconstruidos           | Auth, Storage, Realtime, gateway, imgproxy, PostgreSQL, aplicación y proxy saludables en Compose aislado                  |
| Restauración                      | Manifiesto SHA-256 verificado; recuentos y huellas idénticos con la imagen original y después de endurecer PostgreSQL     |
| Guardas de restauración           | Rechaza una imagen diferente de la registrada y un segundo intento sobre volúmenes ocupados                               |
| Storage restaurado                | PNG y PDF sintéticos recuperados byte por byte con Storage reconstruido                                                   |
| Auth reconstruido                 | Creación sintética, login, refresh, logout y rechazo de refresh revocado; usuario de prueba eliminado                     |
| Migraciones                       | Aplicadas y repetidas con checksum, sin elevar privilegios del ejecutor                                                   |
| PostgreSQL 17.6 → 17.12           | Misma versión mayor; registros idénticos, Vault descifrado y funciones de extensiones verificadas                         |
| Imagen de aplicación actualizada  | Reconstruida con AD HTTP interno; escaneo y gate de las diez imágenes sin hallazgos altos o críticos corregibles          |

La prueba de SSR se ejecutó en un proyecto Docker aislado con DNS de prueba
`inventario.audit.invalid`, certificado sintético y secretos aleatorios. No
utilizó usuarios corporativos reales ni envió mensajes. También se comprobó que
el arranque rechaza una imagen compilada con una clave pública diferente de la
configuración del entorno; al reconstruir con los valores correctos, la salud y
el smoke completo aprobaron.

Se detuvieron los servicios sintéticos antes del respaldo físico de los tres
volúmenes. La restauración se realizó en otro proyecto Compose, con puertos,
redes y volúmenes propios. No se modificaron los contenedores ni los datos de la
instalación original. Los resultados y SBOM por imagen se conservan como
evidencia saneada; un resultado del gate automático no autoriza por sí solo la
habilitación de producción.

Al cerrar la verificación se retiraron los tres proyectos Compose sintéticos,
sus redes y volúmenes. La instalación local original continuó saludable. Se
conservaron los respaldos sintéticos privados, los informes saneados y las
imágenes candidatas para revisión; no hubo commit, push ni despliegue real.

## Antecedentes: ensayo Docker de la base funcional fc79fc6

Los resultados de esta sección corresponden al ensayo previo al endurecimiento,
no sustituyen las verificaciones actuales ni la aceptación del SHA candidato.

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
de GitHub Actions debe comprobarse para el SHA candidato en el repositorio oficial.

## Preparación de actualizaciones por GitHub

Se configuró el repositorio oficial Finesa01/Inventario-TI---Finesa como origin y se
documentó la actualización por SHA aprobado. Se corrigió la selección de RELEASE_TAG
para que aplicación, herramientas y migraciones usen la misma versión.

La prueba Linux `deploy/platform/test-release-tag.sh` aprobó 20 casos con Docker
simulado: precedencia entorno/archivo, bootstrap, comillas y CRLF, rechazo de valores
inválidos/duplicados e intentos de ejecutar comandos mediante el archivo privado.
También se validó la sintaxis YAML del workflow y su resultado agregado.
No se ejecutó un despliegue de producción mediante GitHub. El acceso de escritura al
repositorio oficial fue concedido y se confirmó la publicación posterior de a384a55.
Publicar un commit no activa automáticamente el servidor de Plataforma.

## Validación que debe realizar Plataforma

Antecedente de la actualización de la política de red: `bun run check`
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
