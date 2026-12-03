# Contexto de trabajo de FixIt

**Entrega académica:** [README](README.md), [RUNBOOK](RUNBOOK.md), [guía Web](docs/026.Web-Guide.md), [Cloud](docs/004.Cloud.md) y [025](docs/025.Cloud-Final-Checkpoint.md). El runtime es temporal; no asumir que el URL sigue activo tras expiración.


Antes de intervenir, consulta el [tablero de estado y gates](docs/011.Gates.md) para identificar el corte de Git, los responsables y las decisiones abiertas. Usa [AGENTS.md](AGENTS.md) para las reglas de trabajo y el [índice](docs/000.INDEX.md) para localizar la referencia de cada tema.

## Alcance

FixIt es un piloto académico de soporte IT para Keiser University LAC. Las cuentas representan personas. El acceso se concede por rol y por recurso en un solo tenant. Los requisitos y exclusiones del MVP viven en [002](docs/002.Requirements.md). Los recorridos y decisiones de interfaz viven en [PRODUCT.md](PRODUCT.md) y en los [flujos UI](docs/021.UI-Flows.md).

## Continuidad

| Necesidad | Referencia |
| --- | --- |
| Cambiar una frontera entre servicios | [Contrato REST](docs/openapi.json), [G1](docs/010.G1-Contracts.md) y [modelo de datos](docs/database/README.md) |
| Entender la integración local | [Arquitectura](docs/003.Architecture.md), [handoff](HANDOFF.md) y [runbook](infra/local/README.md) |
| Preparar una revisión o reproducir CI | [Flujo de equipo y CI](docs/016.CI-Team-Workflow.md) y [plan de entrega](docs/005.Delivery.md) |
| Consultar diseño o evidencia de Cloud | [Diseño Cloud](docs/004.Cloud.md), [evaluación académica](docs/017.Cloud-Evaluation.md) y [registro Foundation](infra/cloudformation/DEPLOYMENT-2026-11-23.md) |
| Retomar el despliegue temporal en AWS | [Checkpoint final 2 dic](docs/025.Cloud-Final-Checkpoint.md), [runbook de defensa](infra/cloud/DEFENSE-RUNBOOK.md), [evidencia](infra/cloud/FINAL-CLOUD-EVIDENCE.md); handoff histórico [024](docs/024.Cloud-Deployment-Handoff-Eduardo.md) |

## Historial

El [contexto anterior a la reorganización](https://github.com/caml07/FixIt/blob/fc32723/CONTEXT.md) conserva cronología, acuerdos comunicados y alternativas descartadas. Los [ADR](docs/006.Decisions.md) conservan las razones de diseño. El [spike](docs/013.Spike-Results.md) y el [handoff inicial de Auth](docs/018.Auth-Handoff.md) describen cortes históricos y sus propios límites de evidencia.
