# PostgreSQL · Esquema 3NF y migraciones

El [tablero](../011.Gates.md) identifica la revisión vigente. La tercera migración añade `PASSWORD_CHANGED` al CHECK de auditoría y conserva Prisma y las dos migraciones originales. El smoke SQL aplica los cambios en orden en PostgreSQL 17 desechable.

## Archivos y autoridad

- [schema.prisma](schema.prisma): modelo de Prisma ORM **7.10.1** con una PostgreSQL y esquemas `auth`/`tickets`, y nombre/ON UPDATE de las 12 FK alineados con SQL. Versiones de prueba fijadas en el lockfile de `prototype/auth-g4` (sin lockfile en `dev`); el cliente generado no forma parte de esta rama documental.
- [migrations/20261115000100_initial/migration.sql](migrations/20261115000100_initial/migration.sql): **una unica migracion inicial manual, adoptada por Prisma Migrate**, con 3NF/FK, `CHECK`, indice `lower(email)`, indices parciales y categorias semilla. `npm run db:migrate` pasa en PostgreSQL 17 de prueba con `DATABASE_URL`; queda registrada en `_prisma_migrations`. No duplicar migradores ni generar segunda migracion inicial con `db push`.
- [migrations/20261126000100_ticket_intake_and_evidence/migration.sql](migrations/20261126000100_ticket_intake_and_evidence/migration.sql): delta aditiva para urgencia, prioridad y adjuntos múltiples. Backfill de tickets existentes a `NORMAL`; no modificar la migración inicial.
- [migrations/20261129000100_personal_password_change/migration.sql](migrations/20261129000100_personal_password_change/migration.sql): amplía el CHECK de auditoría para PASSWORD_CHANGED; no reescribe migraciones anteriores.
- [../openapi.json](../openapi.json): contrato REST público e interno 0.6.0 propuesto. Las rutas `/internal/v1` están marcadas con `x-internal` y **no** deben aparecer en el reverse proxy público. El contrato de Socket.IO sigue en [../010.G1-Contracts.md](../010.G1-Contracts.md).

## Tercera forma normal

| Esquema | Tabla | Dependencia funcional | FK y separacion |
| --- | --- | --- | --- |
| `auth` | `users` | `id -> email, display_name, role, account_status, password_hash, ...` | `created_by -> users.id` opcional; el email tiene indice unico case-insensitive |
| `auth` | `sessions` | `id -> user_id, token_hash, scope, expiracion, revocacion` | `user_id -> users.id` |
| `auth` | `account_audit` | `id -> subject, actor, action, timestamp, reason` | Usuario sujeto y actor refieren a `users.id` |
| `tickets` | `categories` | `code -> label, is_active` | Catalogo unico, el nombre no se copia al ticket |
| `tickets` | `support_tickets` | `id -> reporter, assignee, category, title, reporter_urgency, effective_priority, status, version, ...` | FK reales a `auth.users` y `tickets.categories`; prioridad oficial nullable hasta triage |
| `tickets` | `ticket_timeline` | `id -> ticket_id, ticket_version, actor, cambio y valores anteriores/nuevos de urgencia/prioridad` | Una fila por version del ticket; FK a ticket y actor |
| `tickets` | `outbox` | `id -> event_type, payload, aggregate_version, publication status` | FK compuesta `(ticket_id, aggregate_version)` a timeline |
| `tickets` | `ticket_attachments` | `id -> ticket_id, uploaded_by, storage_key, content_type, size, checksum, uploaded_at` | FK al ticket y autor; varios adjuntos por ticket; cuota total validada en Tickets bajo lock de fila |

No repetimos atributos de otras tablas (por ejemplo, email del reporter o label de categoria en cada ticket). El `payload` JSONB de outbox es un **sobre de integracion**, no una segunda tabla de datos del dominio ni fuente de autorizacion. El `ticket_id` de Chat en MongoDB es una referencia logica: Mongo **no** tiene FK a PostgreSQL. Chat consulta permisos vigentes por REST, no por join SQL.

Las restricciones `CHECK`, el indice `lower(email)` y el indice parcial de cola existen en el SQL aunque Prisma no los modele declarativamente. La migracion futura debe conservarlos. La tabla timeline no permite varias filas para la misma version del ticket; cada operacion auditada incrementa version, incluida edicion o cambio de foto. Se genera una fila de outbox para **eventos publicados**, no obligatoriamente para todas las entradas de timeline.

## Cambios atomicos e invariantes

- **Claim:** `UPDATE tickets.support_tickets SET assignee_id = $agent_id, status = 'ASSIGNED', version = version + 1 WHERE id = $id AND status = 'OPEN' AND assignee_id IS NULL RETURNING ...`. Una sola fila ganadora; los demas reciben 409. La operacion completa guarda el timeline y el outbox en la **misma transaccion**, con parametros ligados, nunca interpolacion SQL.
- **Reasignacion/estado/edicion:** comparar version esperada en la transaccion; no emitir outbox de exito para un 409.
- **Passwords:** `auth.users.password_hash` contiene un hash completo **Argon2id PHC**, con sal/parametros gestionados por libreria. La contraseña temporal vence a las 72 h; las sesiones guardan **hash del token opaco de alta entropia**, no Argon2id por solicitud (el token no es contraseña humana).
- **Revocacion:** `revoked_at` y `expires_at` deben comprobarse en cada introspeccion de Auth. Una fila antigua no autoriza al usuario. **Admin (16 nov):** desactivar cambia `account_status=DISABLED`, revoca todas las sesiones y registra `DISABLED` en auditoria dentro de una transaccion. Reactivar conserva ID, cambia a `PENDING_PASSWORD_CHANGE` con temporal Argon2id nueva de 72 h, revoca sesiones y registra `REACTIVATED`; no reutilizar passwords antiguas. No permitir desactivar Admin de bootstrap via HTTP. Se anadio `REACTIVATED` al `CHECK` de auditoria y se reaplico la migracion en PostgreSQL 17 efimero: **PASS** en SQL (16 nov). Consulta la evidencia de revocación en el [tablero](../011.Gates.md).
- **Categorias:** la migracion siembra cinco codigos IT (`NETWORK`, `HARDWARE`, `SOFTWARE`, `ACCOUNTS`, `PERIPHERALS`) sin datos de personas; `GET /api/v1/categories` consulta este catalogo. Su administracion dinamica queda fuera del primer MVP.
- **Urgencia/prioridad (seleccionadas por usuario, 26 nov):** `reporter_urgency` es obligatoria (`LOW`, `NORMAL`, `HIGH`) y editable por el Reporter solo mientras `OPEN`; `effective_priority` inicia `NULL` y admite `P1_CRITICAL`, `P2_HIGH`, `P3_NORMAL`, `P4_LOW`. Solo Agent asignado/Admin la fija; debe existir antes de `IN_PROGRESS` y permanece requerida en `RESOLVED/CLOSED`. Tickets legacy ya avanzados reciben `P3_NORMAL`; los demás conservan prioridad `NULL`. `ticket_timeline` conserva valores anterior/nuevo y exige motivo para cambios posteriores.
- **Evidencia (seleccionada por usuario, 26 nov):** hasta 5 archivos por ticket, máximo 2 videos; JPEG/PNG/WebP hasta 5 MiB por imagen, MP4 hasta 25 MiB por video y 50 MiB combinados por ticket. La migración elimina `UNIQUE(ticket_id)` y limita MIME/tamaño por archivo. El conteo y cuota combinada se verifican en Tickets bajo lock de la fila del ticket; no añadir trigger ni tabla de cuotas. PostgreSQL conserva metadata/checksum/`storage_key`, nunca bytes. Descargas pasan por Tickets con autorización vigente.
- **Storage:** filesystem privado para desarrollo local; S3 privado cuando Cloud esté autorizado. El contrato no expone proveedor ni URLs. No se agrega MinIO como contenedor obligatorio ni un microservicio de archivos; una interfaz interna pequeña permite cambiar el adaptador. «Luz» fue únicamente un ejemplo, no una nueva categoría.
- **Privilegios:** usar un rol DB de migracion distinto de los roles runtime. Auth hace DML solo en `auth.*`, Tickets solo en `tickets.*`; las FK cruzadas **no** justifican acceso a hashes. Los `GRANT` y credenciales de cada entorno se prepararan en operacion, no dentro de esta migracion.

## Verificación del modelo

- **Verificación anterior de Tickets.** La [suite de intake](https://github.com/caml07/FixIt/blob/1d082c3/services/tickets/test/intake.integration.test.mjs) incluye claim concurrente y rollback. La [suite de adjuntos](https://github.com/caml07/FixIt/blob/1d082c3/services/tickets/test/attachments.integration.test.mjs) incluye cuotas y bloqueo de fila. La [frontera con Auth real](https://github.com/caml07/FixIt/blob/1d082c3/services/tickets/test/auth-real.integration.test.mjs) usa roles runtime separados.
- **Verificación pendiente del corte acordado.** Ejecutar el smoke de las tres migraciones y comprobar CHECK, índices especiales, backfill, permisos por rol y drift representable por Prisma. Acordar grants definitivos según [G1 §0.4](../010.G1-Contracts.md#04-decisiones-a-ratificar-y-trazabilidad).
- **Historial.** El [README de base de datos previo](https://github.com/caml07/FixIt/blob/fc32723/docs/database/README.md) conserva el smoke inicial, el ensayo SQL de claim, la comparación estática y el resultado de Prisma 7.10.1 con dos migraciones.

**Fuentes:** [rubrica COP3851](../references/COP3851_Capstone_2026-11-11.md), [G1](../010.G1-Contracts.md), [Prisma v7 multi-schema](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/multi-schema), [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
