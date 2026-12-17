# Manual de usuario

[Índice de documentación](README.md) · Jerarquía actualizada el 17 de diciembre de 2026.

## 1. Ingreso y preparación

Con la instalación encendida, abrir `http://localhost:8080` en el equipo servidor o la URL HTTPS corporativa del despliegue. La pantalla **Acceso al sistema** utiliza el usuario y contraseña corporativos. Cada persona necesita una cuenta autorizada en el inventario y vinculada con su usuario AD; pertenecer al directorio no concede acceso por sí solo.

Ingresar con el usuario de red (sin `FINESA\` ni `@dominio`) y la contraseña corporativa. Se conservan los permisos de la cuenta vinculada. El mensaje de acceso corporativo no disponible indica que falta la configuración del servicio. El formulario requiere abrir la aplicación por HTTPS o en localhost desde el equipo servidor; no transmite contraseñas corporativas desde una dirección LAN por HTTP. La conexión interna entre el servidor y el microservicio AD utiliza HTTP según lo confirmado por Plataforma.

USRINVTI es el único **superadministrador** y abre inicialmente **Administradores**. Desde allí consulta el usuario AD, comprueba su nombre/correo de solo lectura y crea, suspende o reactiva administradores. No opera el inventario. Los administradores abren el **Panel**, tienen funciones operativas completas y fijas, y gestionan los auxiliares. Solo USRINVTI consulta la auditoría general.

En **Auxiliares y permisos → Nuevo auxiliar**, el administrador introduce únicamente el usuario AD, consulta sus datos y selecciona sus permisos. El nombre y correo se recuperan del directorio y no se escriben manualmente. El servidor los comprueba nuevamente al confirmar. El alta vincula el usuario AD y exige una sesión corporativa; no crea ni copia una contraseña local. Todos los administradores del mismo ecosistema pueden gestionar esos auxiliares. Para cambiar sus funciones, editar los permisos; para retirar el acceso, suspender la cuenta. Las cuentas antiguas sin vínculo y los empleados requieren revisión de TI.

Si la cuenta está inactiva o carece de rol, la aplicación no habilita los módulos. Para recuperar el acceso corporativo, solicitar a TI que revise el usuario AD y su vinculación con el inventario. El PIN y la recuperación por correo locales no cambian la contraseña corporativa.

En **Ajustes**, revisar nombre, apariencia y cierre por inactividad. El valor inicial de inactividad es 30 minutos; la configuración se guarda en el navegador. El personal puede registrar su firma técnica para las actas. Las opciones disponibles dependen del rol.

Antes de la primera operación, el administrador prepara los catálogos, registra su firma técnica y habilita los auxiliares con sus permisos. La [matriz de permisos](roles-y-seguridad.md) explica qué acciones puede delegar. El procedimiento de TI para activar USRINVTI y la gestión de cuentas se describen en [Jerarquía de usuarios](jerarquia-usuarios.md).

## 2. Navegación

| Módulo                  | Uso principal                                                         |
| ----------------------- | --------------------------------------------------------------------- |
| Panel                   | Resumen del inventario y alertas operativas                           |
| Equipos                 | Registro, búsqueda, ficha técnica, estados e historial                |
| Empleados               | Datos del responsable, equipos, actas y acceso al portal              |
| Actas                   | Entrega, devolución, cambio, firma y repositorio documental           |
| Reabastecimiento        | Mínimos de stock, pedidos y recepción                                 |
| Proveedores             | Directorio, artículos asociados y recepción directa de stock          |
| Carga masiva            | Plantillas, validación e importación de inventario inicial            |
| Estadísticas y reportes | Indicadores y exportación de información                              |
| Catálogos               | Marcas, tipos de equipo, sedes, áreas y empresas                      |
| Auxiliares y permisos   | Gestión compartida de auxiliares y sus permisos, solo administradores |
| Administradores         | Alta, suspensión y reactivación de administradores, solo USRINVTI     |
| Auditoría               | Consulta y exportación de eventos, solo USRINVTI                      |
| Mi portal               | Activos y actas del empleado, fallas y certificaciones                |

La navegación muestra únicamente los módulos del rol. USRINVTI ve Administradores y Auditoría, además de sus ajustes personales. Un administrador no puede abrir esas pantallas escribiendo su URL; un auxiliar tampoco puede abrir la gestión de usuarios. El historial de movimientos de equipos y actas sigue siendo parte de la operación y no equivale a la auditoría general.

En equipos, empleados y actas, utilizar los filtros y la paginación para localizar registros. Una pantalla sin resultados puede deberse a los filtros o al alcance de la cuenta. Si aparece un error de consulta, reintentar; una lista conservada tras un fallo temporal puede representar la última lectura disponible.

## 3. Catálogos y empleados

Los catálogos normalizan los valores utilizados en formularios e importaciones. **Modelo** es un dato de la ficha del equipo, no un catálogo independiente. Crear los valores necesarios y revisar su estado activo antes de importar o registrar información.

Para un empleado:

1. Abrir **Empleados** y registrar identificación, nombre y demás datos organizacionales.
2. Verificar la cédula: es única globalmente en la base.
3. Abrir su ficha para consultar equipos y movimientos.
4. Habilitar o regenerar el PIN de acceso si necesita el portal; entregar ese PIN al empleado por un canal apropiado.
5. Antes de retirar al empleado, completar las devoluciones y resolver sus pendientes. La base aplica la condición de paz y salvo y puede rechazar el retiro.

Registrar una persona no implica que ya tenga una cuenta habilitada para entrar al portal.

## 4. Gestión de equipos

Registrar el tipo, serie o código interno y los datos disponibles: marca, modelo, activo fijo, nombre de equipo, sistema operativo, sede, compra, proveedor y garantía. Los equipos sin serial pueden recibir un código interno `FIN-ACC`. La serie y la placa de activo fijo, cuando se diligencia, no deben duplicarse.

| Estado          | Significado y operación habitual                                           |
| --------------- | -------------------------------------------------------------------------- |
| Disponible      | Se puede seleccionar para una entrega                                      |
| Asignado        | Está a cargo de un empleado                                                |
| En alistamiento | Está en revisión o preparación; finalizar alistamiento lo deja disponible  |
| En reparación   | Tiene una intervención abierta y puede conservar el empleado relacionado   |
| De baja         | Salida definitiva; no admite volver a otro estado mediante el flujo normal |

La ficha permite consultar historial, actas relacionadas, información de compra y soportes. Para cambiar datos descriptivos, utilizar la edición de ficha. La corrección de serie es una acción exclusiva del administrador que exige motivo y queda registrada.

Para enviar un equipo a reparación, elegir el cambio de estado, registrar motivo y proveedor si aplica. Al finalizar la reparación, indicar si vuelve al empleado vinculado o queda disponible. Si se necesita un reemplazo temporal, el flujo de contingencia permite crear un acta de préstamo para un equipo disponible y una fecha límite.

La baja es exclusiva del administrador y requiere motivo. El soporte de baja es **opcional** en la interfaz actual y tiene un máximo de 10 MB. Conservar el soporte cuando el procedimiento interno de la empresa lo requiera.

## 5. Crear y firmar actas

La creación deja el acta **pendiente**. Los movimientos de entrega y devolución se aplican al confirmar su firma, no al guardar el formulario. Los equipos incluidos en actas pendientes quedan reservados frente a movimientos incompatibles.

### Entrega

1. Abrir **Nueva acta** y elegir **Entrega**.
2. Seleccionar un empleado activo y uno o varios equipos disponibles.
3. Registrar estado físico, accesorios, notas y observaciones.
4. Crear el acta y revisar el resumen.
5. El empleado revisa y acepta desde el correo corporativo.
6. Confirmar que el acta figura como firmada y que los equipos quedaron asignados al empleado.

Un préstamo se representa como una entrega marcada `es_prestamo` con fecha de vencimiento. No es un cuarto tipo de acta ni un sexto estado de equipo. Al firmarse, la fecha se copia al equipo; una devolución posterior la limpia.

### Devolución

Seleccionar **Devolución**, el empleado y los equipos asignados que reintegra. Para cada línea definir el destino: disponible, en alistamiento o en reparación. Registrar las condiciones y firmar. La confirmación libera al empleado de esos equipos y aplica el estado de destino.

### Cambio

Elegir **Cambio** y seleccionar al menos un equipo que el empleado devuelve y uno disponible que recibe. Revisar la dirección de cada línea y el destino de lo devuelto. Una sola firma aplica ambos movimientos. El auxiliar necesita los permisos de entrega y devolución.

### Aceptación por correo corporativo

Registre la firma técnica en Ajustes y un correo **@finesa.com.co** en la ficha del empleado. Seleccione **Crear acta y enviar por correo**. El sistema envía el PDF pendiente y un enlace válido por **72 horas**.

El empleado abre **Revisar y aceptar acta** desde la red corporativa o VPN, revisa el documento, marca su conformidad y pulsa **Aceptar y firmar**. No dibuja una firma ni necesita PIN. Abrir el correo, visitar el enlace o responder «recibido» no registra la aceptación.

En el **Repositorio de actas**, la acción **Correo** abre el estado del envío y permite enviar, reintentar o reenviar sin salir del listado. **Ver acta** abre el detalle; la descarga de PDF y la anulación se muestran según el estado y los permisos. El detalle también muestra destinatario, vencimiento y resultado del envío. Si falla, conserve la misma acta y reintente. **Reenviar acta por correo** invalida el enlace anterior; los cambios del documento o destinatario también lo invalidan. La firma técnica se conserva como copia asociada al acta.

La aceptación genera un PDF definitivo con la constancia y hash SHA-256. Consulte el estado antes de repetir una operación cuya respuesta se perdió. Las actas históricas firmadas permanecen disponibles. Consulte [configuración y recuperación del envío](aceptacion-por-correo.md).

### Anulación

Solo el administrador puede anular, siempre indicando motivo. El acta conserva trazabilidad y sus enlaces pendientes quedan invalidados. **Anular un acta firmada no revierte los movimientos de los equipos**. Revisar el inventario y realizar la corrección operativa que corresponda; la propia pantalla advierte que puede ser necesario ajustar los estados.

## 6. Proveedores y reabastecimiento

Crear o actualizar los datos del proveedor y sus artículos asociados. Revisar mínimos de stock en reabastecimiento para identificar faltantes.

Para comprar y recibir:

1. Crear un pedido, seleccionar proveedor y agregar artículos, cantidades y precios de referencia.
2. Guardarlo como borrador o registrarlo como pedido realizado.
3. Al recibir una línea, indicar seriales o cantidad sin serial, datos de los equipos y las placas de activo fijo cuando aplique.
4. Confirmar la recepción: se crean los equipos disponibles y se actualizan las cantidades recibidas en una transacción.
5. Revisar el estado del pedido: puede quedar parcial o recibido. No se permite recibir más de lo pendiente.

Los estados son borrador, pedido, parcial, recibido y cancelado. La cancelación solicita motivo. El código no implementa un circuito separado de aprobación jerárquica de compras.

La recepción directa desde Proveedores registra un lote de equipos; no sustituye la recepción de una línea de pedido cuando se necesita actualizar sus cantidades.

## 7. Carga masiva

1. Abrir **Carga masiva** y descargar la plantilla generada por la aplicación para obtener los catálogos vigentes.
2. Diligenciar las hojas `Empleados`, `Inventario_Equipos` y `Asignaciones` necesarias, conservando sus encabezados. Mantener identificaciones, seriales y placas como texto para evitar que Excel cambie su formato.
3. Cargar el archivo y revisar las filas nuevas, existentes, inválidas y los avisos. El importador define límites de 15 MB y 5.000 filas por hoja.
4. Resolver los errores. Si faltan valores de catálogo, revisar la opción de creación y los permisos antes de autorizarla.
5. Confirmar y esperar el resultado. Revisar los registros insertados, omitidos y fallidos antes de repetir una carga.

Los registros detectados como existentes **se omiten**, no se actualizan de forma general. El procesamiento usa lotes de 200 y puede reintentar filas individualmente. **Todo el archivo no constituye una única transacción**: un fallo puede dejar registros anteriores correctamente cargados. Corregir y volver a validar antes de reintentar evita asumir que todo se deshizo.

Las asignaciones iniciales usan una RPC específica; son una carga de situación inicial y no una firma de entrega ordinaria. Los importadores CSV disponibles en las pantallas también exigen sus permisos correspondientes. Mantener la sesión durante la operación; cambiar de usuario invalida el trabajo pendiente del importador.

## 8. Portal del empleado

El empleado puede consultar sus equipos, incluidos los relacionados con reparación, revisar y firmar actas pendientes, consultar su historial y descargar documentos disponibles. También puede reportar una falla de sus equipos y responder campañas de certificación.

Para reportar una falla, seleccionar el equipo, describir el problema y enviar. Esto crea un reporte dentro de la aplicación; no presupone integración con un sistema externo de tickets. Para una certificación, indicar cuáles equipos conserva y explicar los faltantes antes de confirmar.

## 9. Reportes y auditoría

Aplicar los filtros del módulo antes de exportar y comprobar fecha, alcance y cantidad de registros del archivo. El repositorio ofrece documentos individuales y descarga agrupada; las opciones de CSV, Excel o PDF dependen de la pantalla. Los reportes de análisis no reemplazan el PDF firmado de un acta.

Solo USRINVTI, como superadministrador, puede consultar auditoría, ampliar un evento y exportar los cambios disponibles. La bitácora no se edita ni elimina desde la aplicación. Los administradores y auxiliares autorizados conservan sus reportes e historiales operativos, sin acceder a esa bitácora.

**Fuentes:** [rutas](../src/routes/_authenticated/), [constantes](../src/lib/constantes.ts), [importador](../src/components/ImportExcel.tsx), [pedidos](../src/components/Pedidos.tsx) y [firmas](../src/lib/firmas.functions.ts).
