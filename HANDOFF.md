# FixIt — Handoff de integración local

**Corte:** 29 de noviembre de 2026, America/Managua. Replay de Chat corregido, carga de diez usuarios, seguridad local, backups recurrentes y preflight Cloud verificados con los límites de 019. No iniciar despliegue ni eliminar recursos de rollback solo por leer este documento.

## Retomar aquí

- Reanudar el worktree de Magia `/home/caml/.codex/worktrees/aefb/FixIt`, rama `local-integration`, que sigue a `origin/local-integration`. Base técnica verificada del producto: `30d96f3`; respaldo/restore y regresiones del manifest: `3e926f2`; migración del demo: `003dc30`. Este handoff es posterior y solo documental.
- Usar `cam-route` (Deep para cambios transversales), `fixit-contract-first`, `fixit-ci-handoff`, TDD y `no-commit-secrets`. Leer primero [CONTEXT](CONTEXT.md), [gates](docs/011.Gates.md), [evidencia académica](docs/019.Local-Verification.md), [seguridad](docs/012.G3-Security-Consistency.md) y [runbook local](infra/local/README.md).
- Verificar `git status -sb`, `git fetch origin`, estado de CI y contenedores antes de operar. No resetear worktrees ajenos. `dev` sigue siendo la línea de contratos/documentación y `main` no se modifica. No fusionar ramas sin autorización y revisión del equipo. El usuario autorizó commits atómicos y push de cambios locales verificados en esta rama.
- **Sin AWS/Fargate por ahora.** Usuario quiere probar sobre su hardware primero. No crear recursos, cambiar permisos cloud ni usar datos institucionales.

## Estado real al cierre

CI [46240635201](https://github.com/caml07/FixIt/actions/runs/46240635201), commit `30d96f3`: cuatro jobs SUCCESS (paquetes, documentación/OpenAPI, imagen Auth, migraciones PG17). El fallo anterior de inicialización PG fue corregido en `8f44eba` esperando TCP y aplicando todas las migraciones.

| Entorno | Estado | Datos |
| --- | --- | --- |
| Demo `https://localhost:8443` | 7 contenedores detenidos al iniciar esta sesión, sin cambios, migración y API PASS históricos | 5 volúmenes nombrados; datos verificados; **no reseedear** |
| Rollback demo | 7 originales detenidos (IDs preservados) | Volúmenes anónimos y capas originales; **no borrar ni iniciar junto al demo** |
| Recovery `https://localhost:9443` | 7 contenedores detenidos normalmente | 4 volúmenes nombrados + configdb anónimo de Mongo; datos sintéticos preservados |
| Restore `https://localhost:10443` | 7 contenedores detenidos normalmente, restore y Chromium PASS | 5 volúmenes nuevos; datos restaurados y prueba sintética posterior |
| Verification `https://localhost:11443` | 7 contenedores detenidos tras carga y E2E PASS | 5 volúmenes nombrados, datos sintéticos y evidencia preservados |

Prefijos: `fixit-integration-*` (red `fixit-demo-migrated-net`), `fixit-demo-rollback-*` (red original `fixit-integration-net`), `fixit-recovery-*` y `fixit-restore-*`. El demo actual utiliza cinco volúmenes etiquetados demo. Los originales están detenidos, preservados para rollback; no hacer `podman rm -v`, prune, reset ni volver a ejecutar start.sh. No borrar ni rotar credenciales sin indicación. Los certificados locales duran siete días; comprobar vigencia. Reanudar recovery según el runbook, no reseedear.

Credenciales exclusivamente locales: `.gate2-work/demo-migrated/runtime/accounts.json` (demo activo), `.gate2-work/local-stack/runtime/accounts.json` (rollback) y `.gate2-work/recovery/runtime/accounts.json` (recovery), modo 0600 e ignorados por Git. No copiar valores a chats, docs o logs. Las contraseñas de usuarios activados pueden haber cambiado respecto al archivo inicial. Admin del demo fue actualizado en el archivo local por solicitud del usuario y verificado en Chromium. Cuentas nominales demo: Admin ADMIN, Rina y Valeria SUPPORT_AGENT, Eduardo REPORTER; cuentas de smoke separadas. No modificar cuentas nominales para pruebas.

## Qué está implementado

- Auth: sesiones opacas, RBAC, Argon2id/blocklist, CSRF/Origin, activación y cambio personal con confirmación y visibilidad, administración y revocación. Propuesta 0.6.0 agrega cambio personal y auditoría PASSWORD_CHANGED. Cuota por correo y presupuesto colectivo por peer para NAT universitario; gateway y UI 429.
- Tickets: intake/evidencia, edición OPEN, claim, prioridad oficial, reasignación Admin de ASSIGNED/IN_PROGRESS, timeline, resolución y cierre. El agente anterior pierde nuevas lecturas/envíos; información previamente vista no se puede borrar retroactivamente.
- Chat: Mongo, Socket.IO, permisos actuales, JetStream durable, proyección idempotente, snapshot/reconciliación, avisos mínimos. UI React integrada y vistas de error; Swagger de consulta en `/api-docs/` (22 rutas públicas/25 operaciones, sin internos).
- Últimas pruebas por componente: Auth 21, Tickets 24, Chat 20, React 59 = 124 aprobadas, 5 skips opcionales. Cobertura líneas 94.30%, 94.58%, 97.18%, 66.07% respectivamente (denominadores distintos; E2E no instrumentado). 26 comprobaciones Red Team acotadas y 14 negativas previas; sin certificación integral.
- Recuperación: Chromium E2E PASS en recovery, recreación de Tickets/PG/Mongo/NATS conservó ticket, sesión, timeline, historial, adjunto SHA-256 y durable; outbox 0. Carga 300/300 HTTP 200, cinco usuarios, 10 req/s, 30 s, P95 20.99 ms. No es saturación, RTO total ni prueba de pérdida de disco.
- Evidencia y rúbrica en [019](docs/019.Local-Verification.md); capturas locales en `.gate2-work/local-stack/runtime/evidence/` y `.gate2-work/recovery/runtime/evidence/`. Revisarlas antes de compartir; no publicar secretos.

## Orden recomendado al volver

1. **Backups y restore real (G2/G3): PASS local.** Generación privada `recovery-20261129-01` en `.gate2-work/backups/`, seis TAR y manifest SHA-256 (252673536 bytes). Restore en 10443 con cinco volúmenes nuevos, sesión previa y login nuevo, hashes exactos de ticket/mensajes/timeline/adjunto, denegación al otro Reporter, outbox 0, Chromium E2E con eventos nuevos y ack durable 18/18. Seis tests de manifest PASS. Recovery y restore detenidos; backup y volúmenes preservados. Retención manual; cifrado, off-host/PITR/RTO completo y política de revocación de sesiones de producción pendientes. Ver [runbook](infra/local/README.md) y [evidencia](docs/019.Local-Verification.md).
2. **Migración demo a volúmenes nombrados: PASS local.** Autorizada y ejecutada; backup válido `demo-20261129-02` (254067712 bytes). Hashes exactos de cinco volúmenes importados, ocho tablas PG, dos colecciones Mongo e índices, JetStream ACK 51/51; API PASS antes/después. Demo en 8443 encontrado detenido y preservado; siete originales preservados detenidos. No se probó cookie anterior del demo ni rollback; no volver a snapshot sin reconciliar nuevas escrituras. Backup recurrente implementado y verificado, generación demo-20261129-03; restore integral nuevo y cifrado/off-host pendientes. [Runbook](infra/local/README.md).
3. **Revisión de equipo / G1: propuesta consolidada lista para review.** [010](docs/010.G1-Contracts.md#0-contrato-consolidado-y-revision-coordinada) registra comparación de referencias exactas, C-01–C-08, propietarios, evidencia y secuencia de adopción. Al corte de revisión, las cinco ramas de origen tenían OpenAPI/Prisma/migraciones idénticos 0.5.0; 0.6.0 modifica activate y agrega cambio personal, migración aditiva, avisos y semántica de proyección documentados. Promoción contract-only a dev completada en `fc32723` (OpenAPI, G1, migración aditiva y smoke SQL; sin controladores). Pendientes ratificación de Rina/Valeria y adopción coordinada en features; no fusionar indiscriminadamente.
4. **G2/G3: avance local.** Chat replay red/green, 20/20 tests; 1200/1200 HTTPS y 20/20 WSS en 120 s con 10 usuarios y límites, p95 133/267 ms. 26 Red Team + 15 comprobaciones integración/carga, E2E Chromium, gateway 504 no JSON/503 JSON y recuperación exacta; UI 63/63 con advertencia de resultado incierto. C-07/C-08 tienen [resolución propuesta](docs/010.G1-Contracts.md#043-resolucion-propuesta-para-ratificar-c-07-y-c-08-29-nov): una instancia, peer/identidad sin trust proxy global, errores de gateway separados y reconciliación. Pendiente ratificación, preflight Cloud/proxy y UX de credenciales; contadores distribuidos e IP real se difieren solo dentro del piloto controlado. Restan carreras/grants finales y carga de adjuntos. Ver 019.
5. **G4/G0:** completar casos instrumentados web y skips relevantes, preparar/ensayar defensa y evidencias docentes, contrastar la rúbrica y ratificar con equipo. Gates formales aún no cerrados.
6. **G5:** [preflight offline](infra/cloudformation/RUNTIME-PREFLIGHT.md) preparado y cfn-lint PASS. Sin despliegue; JetStream durable, adaptador S3 adjuntos, secretos, networking real y autorización de costo bloquean runtime definitivo. No inferir que AWS histórico sigue igual.

## Comandos de verificación

En este worktree existe Node 24 local en `.gate2-work/bin`; si es necesario anteponerlo a PATH. Usar dependencias ya instaladas o instalar según runbook. Adaptador local `.gate2-work/bin/podman-local-wrapper.py` para fixtures que esperan sintaxis Docker; no versionado.

```sh
git status -sb
gh run list --branch local-integration --limit 3
export PATH="$PWD/.gate2-work/bin:$PATH"
node scripts/ci/check-docs.mjs
node scripts/ci/check-contract.mjs
# Pruebas completas y cobertura: ver runbook; usar bases desechables.
# Antes de cada commit:
node /home/caml/.agents/skills/no-commit-secrets/scripts/scan-staged.cjs --path "$PWD"
git diff --cached --check
```

**Prompt para otro chat:** «Retomemos FixIt con Magia desde HANDOFF.md de local-integration, en el worktree existente. Backup/restore y migración demo ya verificados; contratos 0.6.0 publicados en dev (fc32723); Chat replay, carga/Red Team, gateway/UI, backup recurrente y red Cloud offline verificados; retoma ratificación del equipo, adopción coordinada y bloqueos Cloud, sin merge no autorizado ni AWS. Sigue CamRoute, tests y commits atómicos.»
