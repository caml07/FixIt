# FixIt · IT Help Desk

FixIt es un piloto académico de soporte informático para Keiser University LAC. Reporter registra incidencias, Support Agent las reclama y resuelve, y Admin gestiona cuentas y reasignaciones. Cada ticket tiene actividad auditable y conversación privada. El piloto utiliza datos sintéticos.

Consulta el [tablero de estado y gates](docs/011.Gates.md) para saber qué contrato está publicado, dónde está el código, qué se verificó y qué decisiones siguen abiertas.

## Documentación y arranque

- [Índice](docs/000.INDEX.md), [requisitos](docs/002.Requirements.md) y [arquitectura integrada](docs/003.Architecture.md).
- [OpenAPI](docs/openapi.json), [contratos G1](docs/010.G1-Contracts.md) y [modelo PostgreSQL y migraciones](docs/database/README.md).
- [Flujos de UI](docs/021.UI-Flows.md) y [brief visual](.impeccable/surfaces/fixit-workspace.md).
- [Integración local reproducible](infra/local/README.md) y [evidencia de la ejecución](docs/019.Local-Verification.md).
- [Flujo Git y CI](docs/016.CI-Team-Workflow.md) y [reglas para agentes](AGENTS.md).
- [Handoff AWS para Eduardo](docs/024.Cloud-Deployment-Handoff-Eduardo.md) · release publicado, bloqueo de red y recuperación. [Diseño del demo](docs/023.Temporary-AWS-Demo.md).

La [especificación original de Valeria](docs/references/FixIt_Project_Specification.pdf), la [adaptación a tres cursos](docs/references/FixIt_Adapting_Cloud_and_Software_Engineering_II_2026-11-10.pdf) y la [hoja Contract-First de COP3851](docs/references/COP3851_Capstone_2026-11-11.md) se conservan como fuentes académicas. La portada de la propuesta original identifica la cuenta de Yaderling.
