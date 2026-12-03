# FixIt — Runbook operativo

Único punto de entrada. Elige el entorno antes de ejecutar comandos. No mezcles perfiles, no reinicialices datos ni copies credenciales a Git. Los comandos de AWS se autorizan por separado; abrir este runbook no autoriza gasto ni modificaciones.

| Objetivo | Procedimiento |
| --- | --- |
| Vista previa UI, fixtures | [Web / synthetic preview](apps/web/README.md#synthetic-preview) |
| Desarrollo integrado nuevo, pruebas y recuperación local | [Runbook local](infra/local/README.md) |
| Demo AWS existente, estado, URL, pausa y reanudación | [Runbook Cloud vigente](infra/cloud/README.md) |
| Datos y evidencias del corte desplegado | [Checkpoint](docs/025.Cloud-Final-Checkpoint.md), [evidencia de red y costos](infra/cloud/FINAL-CLOUD-EVIDENCE.md) |
| Infraestructura fundacional y registros históricos | [CloudFormation](infra/cloudformation/README.md) |
| Evidencia de aceptación y pendientes | [Gates](docs/011.Gates.md), [entrega](docs/005.Delivery.md) |

## Checklist de operación

1. Confirma rama/revisión, entorno y dueño de recursos; consulta `git status -sb`. No usar scripts de Cloud para entornos locales.
2. Local: Node 24.22.3+, Podman, OpenSSL, curl; elegir perfil desechable distinto del demo. Reutilizar un perfil solo por el procedimiento de reanudación. No ejecutar `start.sh` sobre recursos existentes.
3. Cloud: AWS CLI autenticada en la cuenta y región autorizadas. Verificar expiración y estado antes de cambios; si ya fue eliminado, no reconstruir por defecto.
4. Autenticar únicamente cuentas sintéticas. Probar reporter, support agent y admin por separado; no compartir secretos.
5. Capturar evidencia sin credenciales; documentar fecha, revisión, entorno y resultado. Un timeout no confirma rollback.
6. Cerrar sesión y detener únicamente recursos autorizados. Para Cloud seguir el orden de snapshots/pausa y eliminación final. Los costos residuales deben revisarse incluso tras apagar tareas.

## Fallos frecuentes

| Síntoma | Acción segura |
| --- | --- |
| 401 | Revisar sesión, cuenta activa y contraseña; no resetear sin autorización. |
| 403/404 | Comprobar rol/ownership/asignación; no relajar permisos para arreglar una demo. |
| 409 | Recargar detalle/versión y revisar estado; no repetir automáticamente. |
| 429 | Respetar Retry-After y evitar saturación. |
| 502/503/504 o respuesta perdida | Verificar servicio y estado persistido antes de reintentar escrituras. |
| URL Cloud cambia | Verificar Edge y origen permitido con el runbook Cloud; no exponer bases. |
| Backup/snapshot incompleto | Detener el procedimiento, conservar originales, no iniciar bases vacías. |

## Continuidad

[Handoff](HANDOFF.md) conserva ubicaciones locales y antecedentes. [025](docs/025.Cloud-Final-Checkpoint.md) fija la entrega Cloud; no ejecuta acciones. [Web guide](docs/026.Web-Guide.md) describe comportamiento de la aplicación.
