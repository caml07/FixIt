# Esquema 3NF y migracion inicial — Contract-First

**Estado (26 nov 2026):** la migración aditiva `20261126000100_ticket_intake_and_evidence` forma parte de la baseline Contract-First 0.2.0 congelada por el usuario para implementación. `check-docs`, `check-contract`, Redocly 2.79.0 (5 advertencias existentes), `prisma validate` 7.10.1 y `check-migration.sh` pasan; este último aplica baseline + delta y prueba backfill, prioridad, timeline y restricciones de adjuntos en PostgreSQL 17 efímero. Además, `prisma migrate deploy` aplicó las **2 migraciones** en otra PostgreSQL 17 desechable y `migrate status` informó `Database schema is up to date`; `prisma migrate diff --from-migrations ... --to-schema ... --script --exit-code` devuelve **migración vacía** usando un shadow DB temporal. **Nada se ha aplicado a una base compartida**; los `CHECK`/índices especiales siguen requiriendo revisión SQL independiente. La revisión técnica de Valeria/Rina sigue pendiente; la baseline quedó registrada en `dev`. `services/chat` tiene un primer slice local; Tickets/React y la integración real de Auth/Tickets aún no están implementados. G1 sigue sin PASS.

## Archivos y autoridad

- [schema.prisma](schema.prisma): modelo de Prisma ORM **7.10.1** con una PostgreSQL y esquemas `auth`/`tickets`, y nombre/ON UPDATE de las 12 FK alineados con SQL. Versiones de prueba fijadas en el lockfile de `prototype/auth-g4` (sin lockfile en `dev`); el cliente generado no forma parte de esta rama documental.
- [migrations/20261115000100_initial/migration.sql](migrations/20261115000100_initial/migration.sql): **una unica migracion inicial manual, adoptada por Prisma Migrate**, con 3NF/FK, `CHECK`, indice `lower(email)`, indices parciales y categorias semilla. `npm run db:migrate` pasa en PostgreSQL 17 de prueba con `DATABASE_URL`; queda registrada en `_prisma_migrations`. No duplicar migradores ni generar segunda migracion inicial con `db push`.
- [migrations/20261126000100_ticket_intake_and_evidence/migration.sql](migrations/20261126000100_ticket_intake_and_evidence/migration.sql): delta aditiva para urgencia, prioridad y adjuntos múltiples. Backfill de tickets existentes a `NORMAL`; no modificar la migración inicial.
- [../openapi.json](../openapi.json): contrato REST público e interno de la baseline 0.2.0 congelada. Las rutas `/internal/v1` están marcadas con `x-internal` y **no** deben aparecer en el reverse proxy público. El contrato de Socket.IO sigue en [../010.G1-Contracts.md](../010.G1-Contracts.md).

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
- **Revocacion:** `revoked_at` y `expires_at` deben comprobarse en cada introspeccion de Auth. Una fila antigua no autoriza al usuario. **Admin (16 nov):** desactivar cambia `account_status=DISABLED`, revoca todas las sesiones y registra `DISABLED` en auditoria dentro de una transaccion. Reactivar conserva ID, cambia a `PENDING_PASSWORD_CHANGE` con temporal Argon2id nueva de 72 h, revoca sesiones y registra `REACTIVATED`; no reutilizar passwords antiguas. No permitir desactivar Admin de bootstrap via HTTP. Se anadio `REACTIVATED` al `CHECK` de auditoria y se reaplico la migracion en PostgreSQL 17 efimero: **PASS** en SQL (16 nov). La API y la prueba de carrera real con Auth/Socket.IO siguen pendientes.
- **Categorias:** la migracion siembra cinco codigos IT (`NETWORK`, `HARDWARE`, `SOFTWARE`, `ACCOUNTS`, `PERIPHERALS`) sin datos de personas; `GET /api/v1/categories` consulta este catalogo. Su administracion dinamica queda fuera del primer MVP.
- **Urgencia/prioridad (seleccionadas por usuario, 26 nov):** `reporter_urgency` es obligatoria (`LOW`, `NORMAL`, `HIGH`) y editable por el Reporter solo mientras `OPEN`; `effective_priority` inicia `NULL` y admite `P1_CRITICAL`, `P2_HIGH`, `P3_NORMAL`, `P4_LOW`. Solo Agent asignado/Admin la fija; debe existir antes de `IN_PROGRESS` y permanece requerida en `RESOLVED/CLOSED`. Tickets legacy ya avanzados reciben `P3_NORMAL`; los demás conservan prioridad `NULL`. `ticket_timeline` conserva valores anterior/nuevo y exige motivo para cambios posteriores.
- **Evidencia (seleccionada por usuario, 26 nov):** hasta 5 archivos por ticket, máximo 2 videos; JPEG/PNG/WebP hasta 5 MiB por imagen, MP4 hasta 25 MiB por video y 50 MiB combinados por ticket. La migración elimina `UNIQUE(ticket_id)` y limita MIME/tamaño por archivo. El conteo y cuota combinada se verifican en Tickets bajo lock de la fila del ticket; no añadir trigger ni tabla de cuotas. PostgreSQL conserva metadata/checksum/`storage_key`, nunca bytes. Descargas pasan por Tickets con autorización vigente.
- **Storage:** filesystem privado para desarrollo local; S3 privado cuando Cloud esté autorizado. El contrato no expone proveedor ni URLs. No se agrega MinIO como contenedor obligatorio ni un microservicio de archivos; una interfaz interna pequeña permite cambiar el adaptador. «Luz» fue únicamente un ejemplo, no una nueva categoría.
- **Privilegios:** usar un rol DB de migracion distinto de los roles runtime. Auth hace DML solo en `auth.*`, Tickets solo en `tickets.*`; las FK cruzadas **no** justifican acceso a hashes. Los `GRANT` y credenciales de cada entorno se prepararan en operacion, no dentro de esta migracion.

**Auditoria de cuentas — correccion autorizada por el usuario:** el rol
`fixit_auth_runtime` necesita leer e insertar en `auth.account_audit`, pero no
modificar, borrar, truncar ni crear triggers en esa tabla. El script operativo
debe revocar los privilegios directos anteriores y fallar si siguen efectivos
por `PUBLIC`, membresias u otros grants. Se eliminan las concesiones automaticas
por esquema hechas por el owner que ejecuta el script; los objetos nuevos se
deben revisar antes de conceder permisos explicitos. Los default privileges
globales, los de otros owners y los LOGIN que heredan roles adicionales
requieren revision del entorno. No se
cambian la estructura, los datos, las rutas ni los privilegios de Tickets. El
ajuste es local hasta la revision y autorizacion de aplicarlo en otro entorno.

## Verificacion y secuencia

**Evidencia adicional 16 nov (sin código del producto ni recursos AWS):** se reejecutó PostgreSQL 17 efímero, sin red, usando `podman run --rm --network none` y `tmpfs`. Dos transacciones concurrentes ejecutaron la cadena `UPDATE` condicionado de ticket + `ticket_timeline` + `outbox` en un solo statement SQL; la ganadora produjo `1|1|1` y la perdedora `0|0|0`. Persistieron un ticket versión 2, una entrada timeline y una outbox. Un segundo caso con evento outbox inválido activó un `CHECK` y produjo **rollback integral**: ticket `OPEN` versión 1, sin timeline ni outbox.

**Prueba de privilegios:** se crearon roles y `GRANT` **solo en ese contenedor desechable**. Auth pudo consultar `auth.*` pero no `tickets.*`; Tickets consultó `tickets.*` pero no `auth.users.password_hash`. Los roles definitivos y sus GRANT no forman parte de la migración actual.

**Comparación estática adicional:** se cotejaron los nombres de columnas mapeados de los 8 modelos Prisma con las 8 tablas SQL: ninguna columna faltante o sobrante. El DDL añade 20 expresiones `CHECK` y 7 índices independientes; este cotejo **no comprueba igualdad de tipos, defaults, unicidad case-insensitive, índices ni drift de Prisma Migrate**.

**Precauciones al implementar Auth:** PostgreSQL exige `temporary_expires_at` para `PENDING_PASSWORD_CHANGE`, aunque Prisma declare el campo nullable y ponga ese estado por defecto: el seeder y el alta de cuentas deben fijar explícitamente la fecha de expiración (72 h). El email es único mediante índice SQL `lower(email)`, no `@unique` en Prisma; usar búsqueda case-insensitive o consulta parametrizada, **no asumir `findUnique({email})`**.



**Evidencia inicial 15 nov (local):** `postgres:17-alpine` con `podman run --rm --network none` y `tmpfs`; `0001_initial.sql` **PASS**, 8 tablas, 12 FK y 5 categorias semilla. Se probaron unicidad de email case-insensitive, FK de reporter y claim secuencial. Redocly valido OAS 3.1.1 (5 advertencias no bloqueantes) y Prisma CLI 7.3.0 valido la sintaxis del schema.

1. Revisar modelo con Valeria y Rina, especialmente FK cruzadas, estados, excepciones y minimizacion de datos.
2. **Validado en prototipo (16 nov):** Prisma 7.10.1 con dependencias en `prototype/auth-g4`; `migrate deploy` aplica la migración versionada y `migrate diff` detecta **cero drift representable en Prisma**. Mantener los `CHECK` y los indices SQL expresionales/parciales en revisiones de migraciones futuras.
3. Repetir desde **Tickets real** la transaccion de claim/timeline/outbox ya ensayada con SQL (16 nov). Aun faltan: provision y GRANTs reproducibles de roles runtime, estados/transiciones completos, comparacion de tipos/defaults/indices Prisma vs SQL, pruebas de migracion de version/rollback y API 409. Las pruebas SQL locales no hacen G1 PASS.
4. Validar [OpenAPI](../openapi.json) (referencias, esquema, tipos de respuesta, seguridad y roles), `prisma validate`, `migrate deploy` y diff contra PostgreSQL 17 desechable. Si se modifica una ruta, corregir contrato **antes** de implementar el endpoint.
5. Probar límites de adjuntos, MIME/tamaño, permisos, cuotas concurrentes, auditoría de urgencia/prioridad y transición a `IN_PROGRESS` sin prioridad. Estas pruebas siguen pendientes hasta que exista Tickets.
6. La baseline 0.2.0 está congelada, validada y commiteada en `dev` antes de generar controladores. La revisión técnica de Valeria/Rina puede documentarse después; no atribuirles aprobación anticipada ni declarar G1 PASS.

**Fuentes:** [rubrica COP3851](../references/COP3851_Capstone_2026-11-11.md), [G1](../010.G1-Contracts.md), [Prisma v7 multi-schema](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/multi-schema), [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
