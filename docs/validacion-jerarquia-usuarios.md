# Validación de la jerarquía de usuarios — 17 de diciembre de 2026

## Alcance

Cambio sobre `25d20c5`: superadministrador único USRINVTI, administradores operativos sin auditoría y auxiliares con permisos asignados. Se conserva el login mediante el microservicio AD existente. No se incorporan MFA, cambios de correo ni el proveedor de login LDAPS directo.

La base local ya contenía las tres migraciones de ecosistema y jerarquía. Sus checksums coinciden con los archivos recuperados. No fue necesario ejecutarlas otra vez, promover cuentas ni alterar identidades, propietarios, permisos existentes o documentos.

## Resultados de este cambio

| Comprobación | Resultado |
| --- | --- |
| Tipos (`bun run typecheck`) | Aprobada. |
| Unitarias y PostgreSQL aislado (`bun run test`) | 709 pruebas aprobadas en 61 archivos. |
| Lint (`bun run lint`) | Cero errores; 17 advertencias de Fast Refresh. |
| Compilación local (`node scripts/local.mjs build`) | Aprobada; advertencias de dependencias y API de validación de TanStack obsoleta. |
| Runtime (`bun run test:runtime`) | 74 aprobadas, dos omitidas y una excedió el umbral temporal mientras corrían comprobaciones paralelas. |
| Revisión del fallo temporal | Las siete pruebas de `scripts/telemetry-runtime.test.mjs` pasaron al ejecutarse separadamente, sin modificar el umbral ni el código. |
| Integridad local antes/después | 30 de 30 tablas conservaron exactamente recuentos y SHA-256. |
| Cola de correo antes del reinicio | Cero solicitudes en preparación o envío. No se enviaron correos reales. |
| Arranque local | El iniciador confirmó la instancia activa y sus servicios; `http://localhost:8080/` respondió HTTP 200 y mostró la pantalla de ingreso en el navegador. |

Las pruebas de PostgreSQL utilizan PGlite y datos sintéticos, sin conexión a la base operativa. Cubren exclusividad de roles, varios administradores en un ecosistema, autorización AD, suspensión y revocación de sesiones, restricciones de auditoría y Storage, inicialización idempotente, preservación de firmas/documentos y reglas de equipos y actas.

La revisión estática independiente comprobó la correspondencia entre interfaz, servidor, RPC y políticas existentes. La copia de la compilación anterior y las verificaciones de integridad se guardaron fuera del repositorio, en el respaldo privado de la instalación.

## Comprobación manual pendiente

El arranque local de la compilación nueva está comprobado. Falta validar el ingreso corporativo real y los flujos visuales autenticados. La pantalla de ingreso, la compilación y las pruebas automatizadas no acreditan una autenticación real contra el directorio.

1. USRINVTI debe abrir **Administradores**, con **Auditoría** y ajustes personales, sin módulos operativos.
2. Un administrador debe abrir el **Panel**, gestionar auxiliares y operar el inventario sin acceso a Auditoría ni Administradores.
3. Un auxiliar debe conservar únicamente sus permisos asignados.
4. Con cuentas de prueba autorizadas, comprobar altas AD, suspensión y reactivación. No utilizar actas operativas ni envíos reales como prueba automática.

Este informe no acredita un despliegue en producción; la publicación del código queda registrada en el commit y su solicitud de integración en GitHub. La [guía de jerarquía](jerarquia-usuarios.md) documenta la inicialización y recuperación compatible.

## Límite conservado

La gestión de auxiliares conserva las operaciones Auth/DB de la versión base, ejecutadas en varias llamadas. Esta entrega no añade provisión recuperable o transacciones distribuidas; ante un fallo intermedio se debe comprobar el estado de la cuenta antes de repetir el alta. La administración nueva de administradores verifica la confirmación del registro y evita borrar una cuenta cuyo alta ya se confirmó.
