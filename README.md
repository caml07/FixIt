# FixIt — IT Help Desk

Piloto académico de Keiser University Latin American Campus. Una aplicación web responsive para reportar, asignar y resolver incidencias IT, con actividad auditable y chat privado. Datos sintéticos; no es un servicio institucional ni un sistema de producción.

**Entrega académica (diciembre 2026):** candidato integrado REST 0.7.0, desplegado en AWS y verificado el 2 de diciembre (Managua). El código en Git no implica que la infraestructura siga activa; el acceso público temporal cambia al reiniciar y el teardown tiene fecha de expiración. Consulta el [checkpoint de Cloud](docs/025.Cloud-Final-Checkpoint.md) y el [tablero de gates](docs/011.Gates.md) para resultados y pendientes. No se declara aprobación conjunta ni disponibilidad de producción.

## Empieza aquí

| Necesidad | Documento |
| --- | --- |
| Ejecutar, verificar, recuperar o apagar | [Runbook operativo](RUNBOOK.md) |
| Entender el producto y sus permisos | [Guía web](docs/026.Web-Guide.md), [requisitos](docs/002.Requirements.md) |
| Comprender servicios y datos | [Arquitectura integrada](docs/003.Architecture.md), [modelo PostgreSQL](docs/database/README.md) |
| Revisar contratos | [OpenAPI 0.7.0](docs/openapi.json), [G1 / Socket.IO / eventos](docs/010.G1-Contracts.md) |
| Revisar AWS | [Arquitectura Cloud](docs/004.Cloud.md), [operación AWS](infra/cloud/README.md), [diagrama](docs/diagrams/fixit-aws-final.svg) |
| Preparar entrega académica | [Checkpoint final A–G](docs/025.Cloud-Final-Checkpoint.md), [rúbrica histórica](docs/017.Cloud-Evaluation.md) |
| Desarrollar y validar | [CI y colaboración](docs/016.CI-Team-Workflow.md), [reglas](AGENTS.md), [índice completo](docs/000.INDEX.md) |

## Stack

React, TypeScript, Vite, React Router y Socket.IO; Node.js/Express para Auth, Tickets y Chat; PostgreSQL 17 con Prisma para Auth y SQL parametrizado para Tickets; MongoDB y NATS JetStream para chat/eventos; NGINX como frontera HTTPS/WSS. Local: Podman y filesystem privado. Cloud: ECS Fargate, RDS privado, EBS cifrado, S3 privado, ECR, CloudFormation y CloudWatch.

## Arranque local

Node 24.22.3+, npm, Podman, OpenSSL y curl. Desde un checkout limpio, sigue la [guía de integración local](infra/local/README.md) para construir imágenes y crear un perfil nuevo. No uses el arranque sobre volúmenes existentes. Para revisar solo la UI, usa el [preview sintético](apps/web/README.md#synthetic-preview).

## Alcance y evaluación

[Fuentes académicas](docs/references/FixIt_Project_Specification.pdf), [adaptación a tres cursos](docs/references/FixIt_Adapting_Cloud_and_Software_Engineering_II_2026-11-10.pdf), [hoja COP3851](docs/references/COP3851_Capstone_2026-11-11.md). Las evidencias están fijadas a cortes Git y entornos específicos. Ningún PASS histórico sustituye la validación de la revisión actual. Nunca publicar datos, credenciales ni secretos de la demo.
