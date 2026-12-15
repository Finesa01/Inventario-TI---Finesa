# Supabase vendorizado

Revisión bc27d2661edd09a5d0b8d76ce33da6d4071a756e (self-hosted/v0.8.3). Configuración oficial, sin datos ni secretos.
`bun scripts/vendor-platform.mjs` genera una referencia en
`.cache/platform-vendor-review`; no sobrescribe esta entrega endurecida. Los
cambios upstream se comparan y se incorporan manualmente, conservando los
controles y las pruebas de seguridad.

`realtime/docker-entrypoint.sh` procede de la revisión
72936847bd8b7fe5a0b2693106354203206d9d65 (14-12-2026). Genera una cookie Erlang
aleatoria para el nodo único y conserva el punto de entrada oficial. El resto de
los archivos conserva la revisión indicada arriba; no se reemplazó configuración
ni información de la instalación local.

En Envoy se elimina el CORS comodín de la configuración original: el navegador
solo accede al BFF del mismo origen. Los logs no incluyen rutas ni consultas y
el gateway elimina `Referer` antes de reenviar peticiones, para que ningún
servicio registre accidentalmente enlaces personales de firma.
