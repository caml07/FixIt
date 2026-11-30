# FixIt — continuidad operativa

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

Todos detenidos al cierre verificado. No rm -v, prune, reset, reseed ni iniciar rollback junto al demo. No revertir sin reconciliar escrituras posteriores. Certificados locales duran 7 días; revisar vigencia. Runtime privado en .gate2-work/demo-migrated/runtime para demo, local-stack/runtime para rollback, recovery/runtime, restore/runtime, verification/runtime para los otros. accounts.json 0600; no copiar valores ni modificar cuentas nominales. Admin, Rina/Valeria (agentes), Eduardo (reporter); fixtures separadas. Backups privados: ver [019](docs/019.Local-Verification.md) y [runbook](infra/local/README.md).

## Retomar

1. Consolidación documental basada en Valeria 4d2a6c3 y Rina 5f41046; revisar [C-01–C-08](docs/010.G1-Contracts.md#04-decisiones-a-ratificar-y-trazabilidad).
2. Resolver C-06 fallos permanentes/agotamiento JetStream; después grants SQL y ratificación ADR-005; revisar fix de historial a32a4d8 (sin merge).
3. Sincronizar contrato 0.6.0 y ejecutar matriz conjunta, cerrar skips/UX, G1/G3 y preparar defensa. Restore integral de nuevas generaciones pendiente.
4. Cloud preflight offline listo; broker, adjuntos, secretos, red y costos pendientes; no AWS ni despliegues sin permiso.

CamRoute, contract-first, TDD y scanner no-commit-secrets antes de commits autorizados. Mantener dev documental, main intacta y no tocar ramas del equipo sin autorización. [CI](docs/016.CI-Team-Workflow.md).

Historial operativo íntegro: [HANDOFF anterior](https://github.com/caml07/FixIt/blob/6c5137a/HANDOFF.md).
