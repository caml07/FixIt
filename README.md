# FixIt — IT Help Desk

**MVP académico single-tenant para Keiser University LAC.** Tres roles (Reporter, Support Agent, Admin), tickets IT, toma atómica, chat y notificaciones dentro del ticket. No es un servicio oficial de la universidad ni usa identidades institucionales reales.

**Estado (26 nov):** `dev` contiene **documentación y contratos, sin aplicación ejecutable**. La baseline Contract-First 0.2.0 está congelada por el usuario para implementación; su commit local se registra antes de los controladores. En `feat/chat-ui` hay un primer Chat Service local con pruebas y fixtures, aún sin commit; React y la integración Auth/Tickets reales siguen pendientes. El prototipo Auth permanece en `prototype/auth-g4`.

## Leer solamente lo necesario

- [Índice y fuentes](docs/000.INDEX.md) — qué documento es la referencia vigente
- [UI/UX design brief](.impeccable/surfaces/fixit-workspace.md) — navegación, pantallas, permisos y estados para desktop y mobile
- [Flujos UI/UX (Mermaid)](docs/017.UI-Flows.md) — recorridos por rol, estados y errores
- [Producto y requisitos](docs/001.Product.md) · [FR/NFR](docs/002.Requirements.md)
- [Arquitectura actual](docs/003.Architecture.md) · [Contratos y permisos](docs/010.G1-Contracts.md)
- [API OpenAPI 0.2.0 (frozen baseline)](docs/openapi.json) · [DB 3NF/FK/migración](docs/database/README.md)
- [Cloud: EC2 vs Fargate/RDS/Atlas, NATS y backups S3](docs/004.Cloud.md) · [Entrega](docs/005.Delivery.md) · [Estado de gates](docs/011.Gates.md)
- [Decisiones](docs/006.Decisions.md) · [Resumen para docentes](docs/014.Resumen-Ejecutivo.md)

## Desarrollo compartido

Para el arranque: [entorno híbrido y fallback local](docs/015.Hybrid-Development.md) y [CI / distribución del trabajo](docs/016.CI-Team-Workflow.md). Las IAs deben leer [AGENTS.md](AGENTS.md) y las skills de proyecto. **Chat + React corresponde al usuario**; Tickets/Valeria y Auth/Rina aún requieren aceptación. `services/chat` ya tiene paquete y pruebas locales; `apps/web` está en construcción. El CI valida Markdown, OpenAPI con Redocly, SQL aislado y los paquetes presentes. No confundir CI verde con integración de servicios reales ni G1/G3/G4 PASS.


## Reglas de colaboración

[CONTEXT.md](CONTEXT.md) es la guía canónica; [CLAUDE.md](CLAUDE.md) es el puente mínimo exigido por COP3851. El profesor Félix exige **OpenAPI y esquema 3NF/FK/migraciones validados y commiteados antes de generar controladores con IA**. La baseline 0.2.0 ya pasó validaciones locales en PostgreSQL 17 desechable y el usuario autorizó su commit local antes de los controladores. La revisión técnica de Valeria/Rina sigue pendiente.

No hacer commits, push, merge ni crear recursos AWS sin autorización expresa. Preparar el MVP y probarlo localmente antes de desplegar.

## Implementación de referencia (fuera de `dev`)

La rama `prototype/auth-g4` conserva el servicio Auth con Express/Prisma, la CLI de bootstrap, scripts SQL para roles y sus pruebas PostgreSQL. **No se ejecuta desde esta rama documental** y no equivale al MVP. La implementación del MVP continúa en ramas de feature después de registrar el commit autorizado de la baseline Contract-First 0.2.0.

## Equipo y fuentes originales

- caml07: Web II y Cloud
- Valeria (avaleria13): Web II y Cloud; autora de la [propuesta original](docs/references/FixIt_Project_Specification.pdf), aunque su portada identifica la cuenta de Yaderling
- Rina (Rinahrrg): Web II y trabajo de Software Engineering II; también puede colaborar con desarrollo y datos

Los roles operativos todavía deben acordarse en equipo. La [adaptación para tres cursos](docs/references/FixIt_Adapting_Cloud_and_Software_Engineering_II_2026-11-10.pdf) es un estudio de alcance, no una rúbrica docente aprobada. La [hoja Contract-First de Félix](docs/references/COP3851_Capstone_2026-11-11.md) sí debe verificarse en la implementación. Las alternativas anteriores se pueden consultar en el historial Git; no son arquitectura vigente.
