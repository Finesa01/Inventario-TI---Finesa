# Validación de adjuntos

Las cargas de facturas pasan por el BFF autenticado. Se admiten únicamente PDF, PNG y JPEG de hasta 10 MiB; el servidor comprueba los bytes y no confía en el nombre ni en el tipo declarado por el navegador. El límite del cuerpo se comprueba también cuando no existe `Content-Length`.

Las imágenes se decodifican y recodifican con Sharp. Se rechazan imágenes dañadas, animadas, de más de 20 millones de píxeles o con una dimensión superior a 8192 píxeles; no se conservan metadatos ni contenido añadido.

Los PDF conservan sus bytes originales para no modificar la evidencia ni invalidar una firma previa del documento. Antes de `PDFDocument.load`, un parser limitado por solicitud comprueba los streams estructurales: hasta 16 MiB de expansión acumulada, 50.000 objetos o entradas de referencias y profundidad 100. Los streams de objetos y referencias admiten ausencia de compresión o filtros Flate; otros filtros estructurales se rechazan. Los streams de imágenes no se descomprimen en esta fase.

Después se comprueban integridad, ausencia de cifrado, entre 1 y 500 páginas y ausencia de acciones activas o archivos incrustados, incluidos diccionarios anidados y de streams. Se rechazan nombres con codificaciones ambiguas que la versión de pdf-lib no interpreta de la misma forma que un lector PDF. Un documento que no cumpla estos límites deberá exportarse de nuevo como PDF estático; no se debe desactivar la validación para admitirlo.

Las descargas llevan `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` y una CSP con `sandbox`, tanto en el BFF como en el proxy. Estos controles no sustituyen una solución antimalware del servidor, si Plataforma la exige.

Las pruebas en `tests/unit/adjuntos.test.ts` cubren PNG/JPEG, formatos falsificados, archivos dañados, PDF normal con objetos comprimidos e imágenes, acciones activas con y sin escapes, expansión estructural excesiva y contadores de referencias fuera del límite. Las pruebas no usan documentos ni usuarios reales.
