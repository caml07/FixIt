# FixIt — AWS runbook (operación vigente)

Corte integrado 0.7.0, verificado el 2 dic 2026 Managua. [Checkpoint](../../docs/025.Cloud-Final-Checkpoint.md), [evidencia](FINAL-CLOUD-EVIDENCE.md), [arquitectura](../../docs/004.Cloud.md). Este runbook solo opera el entorno académico existente hasta su expiración. Los comandos de provisionamiento anteriores están archivados en [LEGACY-RUNBOOK](LEGACY-RUNBOOK.md); no ejecutar sobre la demo actual. No CloudFront, EC2 de aplicación, Atlas ni dominio propio obligatorio.

## Prerrequisitos y guardrails

AWS CLI v2 autenticada, Python 3 y acceso autorizado a us-east-1. El operador del corte usó CLI local (no CloudShell remoto). Desde la raíz del repositorio:

```sh
aws sts get-caller-identity --query Account --output text
aws configure get region
python3 -B infra/cloud/defense.py --help
```

La cuenta esperada está fijada en defense.py y el tag Deployment es fixit-demo-2026-12-04. El guard verifica cuenta, ventana y Scheduler. No ejecutar si faltan stacks, si expiró la ventana, si la cuenta no coincide o si existen datos no verificados. No reinicializar, reseedear, importar de nuevo, actualizar imágenes ni cambiar el dominio para resolver un error de demo. No copiar secrets, PKI ni backups al repositorio. La ruta privada de receipts es ~/.local/state/fixit-demo-2026-12-04/ en el operador original; un clone no recupera esos archivos.

## 1. Verificar runtime y acceder

```sh
python3 -B infra/cloud/defense.py status
python3 -B infra/cloud/defense.py verify
cat ~/.local/state/fixit-demo-2026-12-04/public-origin
```

Esperar seis servicios 1/1 y COMPLETED, RDS available/private y HTTPS /health. Si el túnel cambia tras reiniciar Edge, revisar task/logs y, con autorización, usar `python3 -B infra/cloud/defense.py activate --apply` para descubrir y configurar exactamente el nuevo origen; necesita receipts de restauración. No usa ACM pendiente ni ALB como ingreso público de aplicación. El URL histórico no garantiza disponibilidad actual.

Smoke autenticado (Fish, en Bash sustituir sustitución de comando por la sintaxis propia):

```fish
python3 -B infra/cloud/smoke-demo.py (cat ~/.local/state/fixit-demo-2026-12-04/public-origin) EMAIL
```

Sustituir EMAIL por cuenta sintética activa; introducir password en prompt privado. Comprueba shell React/SPA, cookie, lecturas, WSS autenticado, CSRF y logout. Usar perfiles distintos para pruebas reporter/agent. No mostrar contraseñas ni Secrets Manager values. El ciclo de escritura completo requiere ensayo propio.

## 2. Pausa controlada (solo tras evidencia y autorización)

**Pendiente de validación integral.** No detener Mongo/NATS directamente: los EBS asociados al servicio se eliminan al terminar el task. No borrar stacks.

```sh
python3 -B infra/cloud/defense.py pause --apply
```

El script detiene escritores Auth/Tickets/Chat/Edge, espera, crea snapshots EBS cifrados etiquetados y espera COMPLETED, guarda receipts privados, escala Mongo/NATS a cero con IDs de snapshot y solicita stop RDS. Si la pausa falla a mitad de camino, inspeccionar estados y snapshots antes de continuar; no repetir a ciegas. NAT, ALB, EBS, RDS storage, logs y snapshots pueden seguir generando cargos. Los snapshots son crash-consistent; no prometen cero pérdida ante reemplazo inesperado.

## 3. Reanudar desde pausa

```sh
python3 -B infra/cloud/defense.py start --apply
python3 -B infra/cloud/defense.py verify
```

Requiere snapshots.json y receipts originales, snapshots completados/propietario/tag/cifrado verificados; arranca RDS y restaura servicios de datos antes de Edge, obtiene URL y configura origen. Si no se pausó, ejecutar verify, no start. Comprobar conteos, historial y archivos, y hacer smoke con cuentas sintéticas. No iniciar bases vacías para recuperar disponibilidad aparente. El ciclo completo no fue demostrado al corte.

## 4. Evidencias y troubleshooting

[025](../../docs/025.Cloud-Final-Checkpoint.md) documenta red, datos, presupuesto y entregables. Capturar ECS, rutas, CloudFormation, ECR, RDS, EBS, S3, alarmas y logs del grupo /fixit/demo/db-admin prefijo connectivity/probe/. Tres probes STOPPED exit 0, sin alteración de security groups; datos aislados acreditados por configuración, no probe de egress desde RDS. El stack fixit-demo-services ROLLBACK_COMPLETE es registro histórico; fixit-demo-runtime es el vigente. No repetir el rollback/recovery de [024](../../docs/024.Cloud-Deployment-Handoff-Eduardo.md). Ver [runbook general](../../RUNBOOK.md) para errores HTTP.

## 5. Teardown definitivo

**Actualización 9 dic 2026:** el runtime programado se eliminó el 4 dic (Step Functions `SUCCEEDED` a las 12:18:46 Managua). No ejecutar los procedimientos de arranque/pausa anteriores: el entorno temporal ya expiró. [Acta y evidencia de auditoría](../../docs/027.Cloud-Teardown-Audit.md) registra la limpieza manual del 9 dic: Foundation, expiry, almacenamiento y permisos exclusivos retirados. No ejecutar los procedimientos históricos; quedan revisiones ECS en borrado asíncrono y revisión de facturación.

Scheduler fixit-demo/fixit-demo-expiry confirmado ENABLED para 4 dic 2026 a las 12:00 America/Managua (18:00 UTC); inicia Step Functions de eliminación de runtime. No implica que todos los recursos se hayan eliminado instantáneamente ni que el costo sea cero. Exportar evidencias y respaldos autorizados antes. Revisar ejecución, stacks, tasks, NAT/EIP, ALB y RDS; comprobar residuos exclusivos de FixIt: foundation, ECR, versiones/markers S3, snapshots RDS/EBS, logs, ACM pendiente, task definitions de diagnóstico y permisos temporales/expiry. No eliminar recursos compartidos o de laboratorios ajenos. La eliminación residual no está automatizada/verificada; solicitar autorización y revisar dependencias antes de ejecutar. Confirmar inventario y facturación con latencia tras cierre.

## 6. Mapa de archivos y revisión

| Archivo | Función |
| --- | --- |
| [defense.py](defense.py) | Operación guardada del runtime existente; acciones de bootstrap históricas no son arranque normal. |
| [restore-demo.py](restore-demo.py) | Restauración inicial de datos sintéticos, no comando de reanudación; no repetir. |
| [smoke-demo.py](smoke-demo.py) | Pruebas HTTPS y sesión. |
| [runs-at-tasks](runs-at-tasks.json), [runs-at-services](runs-at-services.json), [runs-at-iam](runs-at-iam.json), [runs-at-ingress](runs-at-ingress.json), [runs-at-teardown](runs-at-teardown.json) | Variantes usadas para el runtime Quick Tunnel y EBS; nombres históricos del dominio. |
| [application-network](application-network.json), [private-postgres](private-postgres.json), [private-attachments](private-attachments.json), [secrets](secrets.json), [observability](observability.json) | Stacks complementarios. |
| [Foundation](../cloudformation/foundation.json) | Infraestructura base. |

Los templates originales CloudFront/efímeros y scripts de publicación se conservan para trazabilidad; no son receta actual. Los workflows CI no despliegan desde main. Las verificaciones de sintaxis no equivalen a un nuevo deploy ni prueban recuperación. Consultar [CI](../../docs/016.CI-Team-Workflow.md) y [evidencia final](FINAL-CLOUD-EVIDENCE.md).
