---
type: architecture-decision-record
status: proposed
reviewed_on: 2026-11-30
decision_id: ADR-005
---

# ADR-005 — Tres servicios, sesiones opacas y eventos durables

## Estado

**Propuesto al equipo; aprobado por Eduardo el 30 nov 2026.** Rina y Valeria respaldaron el concepto general según el reporte del usuario del 15 nov; su ratificación técnica individual sigue pendiente. [Registro de aprobaciones G1](../010.G1-Contracts.md#registro-de-ratificación-30-nov-2026) es la fuente de estado. No equivale a G1 PASS ni autorización Cloud.

## Contexto y alternativas

FixIt es un piloto académico de soporte IT single-tenant. El 11 nov el usuario seleccionó tres runtimes y PostgreSQL compartido; el 15 nov eligió Argon2id en lugar de bcrypt.

| Alternativa | Beneficio | Compromiso |
| --- | --- | --- |
| Monolito modular | Operación y transacciones simples | Menos fronteras de despliegue y ejercicio EDA |
| Core + Chat | Menos runtimes | Identidad y Tickets comparten runtime |
| **Auth + Tickets + Chat** | Autoridad de identidad separada, ownership y contratos explícitos | Más llamadas internas, secretos, procesos y pruebas |
| Más servicios | Granularidad | Complejidad no justificada para MVP |

## Decisión ratificada por Eduardo

- Tres servicios Express independientes tras NGINX HTTPS/WSS; React consume el contrato REST público y Socket.IO. Una instancia por servicio en el piloto controlado (C-07).
- Auth controla identidad, cuentas, Argon2id y sesiones opacas con hash de token en PostgreSQL; sin JWT del navegador. CSRF, Origin, revocación y scopes obligatorios.
- Tickets es dueño de tickets, asignación, timeline, adjuntos y outbox; decide autorización de recursos. Chat consulta identidad y permisos vigentes mediante REST interno autenticado. Eventos, proyecciones y salas no otorgan permisos.
- Una base PostgreSQL 17 para esquemas auth/tickets con FK y roles mínimos separados; Prisma en Auth, pg en Tickets. FK a auth.users no habilita consultas cruzadas. Sin borrado en cascada del historial de usuarios; desactivación. Chat conserva mensajes en MongoDB.
- Ticket + timeline + outbox en transacción SQL; publicación versionada en JetStream al menos una vez, deduplicación finita, snapshot autoritativo y avisos best-effort. Mongo persiste antes de ACK positivo; fail-closed cuando no se puede validar permiso. Se acepta el presupuesto operativo C-06 de 20 fallos persistidos del publicador y MaxDeliver 10 local, con intervención explícita y sin borrado automático.
- Contextos: Identity & Access (generic), IT Support Ticketing (core), Ticket Conversation (supporting). Si la rúbrica SE II exige dos contextos de negocio, revisar Issue Intake / Support Resolution dentro de Tickets sin agregar un runtime por defecto.

## Consecuencias y límites

Se obtiene integridad referencial y autoridad clara, a costa de migraciones coordinadas y dependencia síncrona. Esquemas no son bases aisladas; los LOGIN concretos deben tener roles exclusivos, sin grants directos ni ownership. La política propuesta y aprobada por Eduardo está en [runtime-roles.sql](../../ops/postgres/runtime-roles.sql) y [modelo](../database/README.md).

No hay transacción distribuida PG/Mongo/NATS, exactly-once ni linealizabilidad global; una operación autorizada en vuelo puede finalizar después de reasignar. Las nuevas operaciones se deniegan. Las escrituras de resultado incierto requieren reconciliación (C-08). El piloto usa límites en memoria y peer TCP sin confiar en cabeceras del cliente; reabrir C-07 al escalar o exponer públicamente.

**Evidencia:** aplicación implementada e integrada localmente, contratos versionados antes de controladores, migraciones PG17, pruebas reales de claim, revocación, idempotencia, outbox y E2E. [019](../019.Local-Verification.md) conserva resultados y límites. La carga previa de diez usuarios respalda el piloto local, no capacidad remota. Benchmark Argon2id definitivo, carreras residuales y operación de secretos permanecen sujetos a G2/G3.

Cloud es un gate independiente: dirección Fargate sin EC2 seleccionada el 23 nov, sin runtime desplegado. Persistencia JetStream/adjuntos, red, costos y autorización pendientes. No ratificar infraestructura por aceptar este ADR. Si la arquitectura incumple capacidad o presupuesto, reconsiderar alternativas sin ampliar gasto silenciosamente.

## Criterio para ACCEPTED

Aprobación explícita de Rina, Valeria y Eduardo sobre esta arquitectura, ownership, REST, datos/grants, RBAC, eventos y límites. G1 PASS exige además sincronización y matriz conjunta del corte acordado. Validación docente SE II se conserva como pendiente de G0. [Tablero](../011.Gates.md), [requisitos](../002.Requirements.md), [contrato](../010.G1-Contracts.md), [historial anterior](https://github.com/caml07/FixIt/blob/aac117b/docs/adr/ADR-005-three-services-opaque-sessions.md).
