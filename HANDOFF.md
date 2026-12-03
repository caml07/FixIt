# FixIt — continuidad operativa

## Prioridad actual — 2 diciembre 2026

Retomar desde [025 · Cloud final](docs/025.Cloud-Final-Checkpoint.md) y [runbook de defensa](infra/cloud/DEFENSE-RUNBOOK.md), en worktree 8a7c rama cloud/recovery-eduardo. Seis servicios AWS activos; no repetir migraciones ni iniciar perfiles locales innecesariamente. Prioridad: entregar informe F, capturas, costos, PowerPoint y video; recuperar/pausar solo de forma controlada. Scheduler 4 dic 12:00 Managua; limpieza residual pendiente. El corte local siguiente es histórico.

Leer [tablero](docs/011.Gates.md), [G1](docs/010.G1-Contracts.md), [runbook](infra/local/README.md) y [evidencia](docs/019.Local-Verification.md). No repetir el historial de producto aquí.

## Entorno al corte del 29 nov (verificar antes de usar)

Worktree Magia: /home/caml/.codex/worktrees/aefb/FixIt, rama local-integration. El checkout /home/caml/Projects/FixIt y el worktree dev con cambios Cloud ajenos deben preservarse. git status -sb, git fetch origin, gh run list y podman ps -a antes de operar. Node24 local: export PATH="$PWD/.gate2-work/bin:$PATH"; wrapper Podman local para fixtures Docker si hace falta.

| Perfil | Gateway | Prefijo / red | Datos |
| --- | --- | --- | --- |
| Demo | localhost:8443 | fixit-integration / fixit-demo-migrated-net | 5 volúmenes nombrados, no reseed |
| Rollback | mismo puerto (no iniciar) | fixit-demo-rollback / fixit-integration-net | 7 originales y datos preservados |
| Recovery | localhost:9443 | fixit-recovery / fixit-recovery-net | 4 nombrados + configdb anónimo |
| Restore | localhost:10443 | fixit-restore / fixit-restore-net | 5 nombrados, restore E2E PASS |
| Verification | localhost:11443 | fixit-verification / fixit-verification-net | 5 nombrados, carga/seguridad PASS |

Todos detenidos al cierre verificado. Perfil sintético adicional finalcheck 12443, copia local .gate2-work/finalcheck-4qvfZJ, prefijo fixit-finalcheck y cinco volúmenes: Chromium PASS con candidato del 30 nov; detenido con salida 0, no ejecutar otra vez start.sh sobre ese estado. No rm -v, prune, reset, reseed ni iniciar rollback junto al demo. No revertir sin reconciliar escrituras posteriores. Certificados locales duran 7 días; revisar vigencia. Runtime privado en .gate2-work/demo-migrated/runtime para demo, local-stack/runtime para rollback, recovery/runtime, restore/runtime, verification/runtime para los otros. accounts.json 0600; no copiar valores ni modificar cuentas nominales. Admin, Rina/Valeria (agentes), Eduardo (reporter); fixtures separadas. Backups privados: ver [019](docs/019.Local-Verification.md) y [runbook](infra/local/README.md).

## Retomar

1. Consolidación documental basada en Valeria 4d2a6c3 y Rina 5f41046; revisar [C-01–C-08](docs/010.G1-Contracts.md#04-decisiones-a-ratificar-y-trazabilidad).
2. Candidato local 30 nov: C-06 presupuesto persistente/diagnósticos/recuperación, grants mínimos y alternativa progresiva al fix a32a4d8 verificados en suites y E2E Chromium de finalcheck; Auth recovery adicional PASS. Ver 019. Publicado el candidato mediante commits 3435dd1, 412a9ce y 0aef146; Eduardo aprobó ADR-005, C-01–C-08 y grants en 57973b3. Recabar aceptación de Rina y Valeria; no afirmar adopción de ramas ni aplicar a demo.
3. Sincronizar contrato 0.6.0 y ejecutar matriz conjunta, cerrar skips/UX, G1/G3 y preparar defensa. Restore integral de nuevas generaciones pendiente.
4. Histórico 30 nov: Cloud diferido. Actualización 2 dic: runtime AWS autorizado y operativo; consultar 025 antes de operar.

CamRoute, contract-first, TDD y scanner no-commit-secrets antes de commits autorizados. Mantener dev documental, main intacta y no tocar ramas del equipo sin autorización. [CI](docs/016.CI-Team-Workflow.md).

Historial operativo íntegro: [HANDOFF anterior](https://github.com/caml07/FixIt/blob/6c5137a/HANDOFF.md).
