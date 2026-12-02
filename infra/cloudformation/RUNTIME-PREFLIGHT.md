# Runtime FixIt — preparación offline (29 nov 2026)

**Propuesta, no desplegada.** No ejecutar change sets, crear recursos, usar
credenciales AWS ni comprar servicios externos sin nueva autorización. La
fundación histórica es [foundation](foundation.json); revisar estado y cuenta
real antes de usar sus exports. La selección Fargate sin EC2 y NAT temporal
sigue vigente para el diseño; no implica aceptación de todas las dependencias.

## Plantilla preparada

[runtime-network.json](runtime-network.json) importa VPC y subnets privadas
de Foundation. Define cinco security groups (Edge, Auth, Tickets, Chat, DB),
ocho flujos privados con reglas de entrada y salida, cuatro grupos de logs
de siete días y un DB subnet group. No tiene NAT, ECS service/task, instancia
RDS, credenciales, broker, Mongo ni ingress público. No altera foundation.
El SG DB restringe el egress a HTTPS dentro del CIDR de foundation; las
respuestas stateful no requieren regla adicional. El egress HTTPS de workloads
y 7844 TCP/UDP de Edge es candidato para registro, logs, secretos y Tunnel;
revisar endpoints permitidos antes de producción. No se define ruta Atlas o
broker hasta que exista un proveedor y una política de acceso acordados.

Validado offline: `uvx --from cfn-lint==1.61.0 cfn-lint -r us-east-1 -- infra/cloudformation/runtime-network.json`
(éxito); inspección de tipos y reglas de ingreso sin CIDR público. No garantiza
que los exports sigan existiendo ni prueba conectividad.

## Configuración del futuro runtime

| Componente | Candidato inicial | Precondición de lanzamiento |
| --- | --- | --- |
| Edge (NGINX + cloudflared) | Fargate 0.5 vCPU / 1 GiB, misma tarea o sidecar coordinado | Imagen Edge con bundle React/Swagger, configuración DNS interna y Tunnel nombrado, origen HTTPS y confianza de proxy revisada. No publicar rutas internas ni asignar IP pública. |
| Auth | Fargate 0.5 vCPU / 1 GiB | Imagen por digest; RDS TLS verificado; AUTH_DATABASE_URL, AUTH_CSRF_KEY y ambos bearer de servicio desde secretos distintos; corpus SecLists aprobado como archivo privado montado en AUTH_PASSWORD_BLOCKLIST_FILE. |
| Tickets | Fargate 0.5 vCPU / 1 GiB | RDS TLS y rol mínimo; AUTH_INTERNAL_URL, TICKETS_PUBLIC_ORIGIN, tokens y endpoint TLS de NATS; almacenamiento privado durable de adjuntos. |
| Chat | Fargate 0.5 vCPU / 1 GiB | Mongo Atlas autenticado/TLS; AUTH_URL, TICKETS_URL, PUBLIC_ORIGIN, CHAT_SERVICE_TOKEN y credenciales de NATS. La validación actual de MONGO_URI exige prefijo mongodb://; verificar URI no-SRV de Atlas con TLS, o cambiar el contrato de configuración de forma coordinada. |
| RDS | PostgreSQL privado, subnet group en dos AZs | Clase, versión, cifrado, costos, roles y migración coordinados; separar usuario migrador de runtime. |
| Atlas | Servicio externo | Elegibilidad/costo, TLS, egress y allowlist de NAT; jamás 0.0.0.0/0. |
| JetStream | Servicio durable externo o topología alternativa acordada | TLS, credenciales, persistencia real, provisionamiento stream/durable, pérdida/replay y pruebas de restauración. |

Los límites locales medidos (0.5 vCPU/512 MiB para cada API) no son
combinación válida de tarea Fargate. Se propone 0.5 vCPU/1 GiB por tarea,
no un benchmark remoto. Cloudflared no se incluyó en la carga local.
Ver [combinaciones Fargate](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-cpu-memory-error.html).

## Bloqueos que impiden registrar un runtime definitivo

- **JetStream:** un volumen EBS ligado a una tarea gestionada por un ECS Service
  se elimina al terminar la tarea. EFS es NFS y NATS recomienda evitar NAS/NFS
  para JetStream; no vender un servicio con EBS efímero o EFS como durable.
  Evaluar un proveedor JetStream administrado compatible con TLS/token, o una
  topología de almacenamiento por nodo con recuperación explícita. Fargate
  standalone puede conservar un EBS, pero eso no demuestra recuperación
  automática de un service. No crear suscripción ni introducir EC2.
  [AWS EBS/ECS](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ebs-volumes.html)
  · [NATS configuración oficial](https://github.com/nats-io/nats.docs/blob/master/running-a-nats-service/configuration/README.md).
- **Adjuntos:** Tickets actual utiliza `TICKETS_ATTACHMENT_DIRECTORY` y no se
  verificó adaptador S3. S3 de releases no equivale al almacén privado de
  evidencias. Valeria debe acordar el adaptador durable y reconciliación de
  archivo/metadata, permisos IAM acotados y prueba de descarga/restauración.
  No montar almacenamiento temporal como sustituto.
- **Secretos, roles, red:** definir ARN de cada secreto y execution role mínimo
  por módulo; credenciales no se introducen en parámetros en texto plano,
  logs o imágenes. DNS/service discovery privado, TLS entre dependencias,
  C-07/C-08 y permisos SQL finales. No declarar listos hasta integración real.
- **Imágenes y arranque:** usar digest inmutable de ECR por commit, no latest.
  Migrar PG antes de arranque de APIs; seeder separado, corpus real aprobado,
  broker provisionado y datos sintéticos. No reutilizar credenciales del demo.

## Estimación parcial de presupuesto

Ejemplo de planificación us-east-1 Linux/x86 bajo demanda, no cotización ni
saldo de créditos: 4 tareas × 0.5 vCPU / 1 GiB, tarifa ilustrativa de AWS
0.04048 USD/vCPU-h y 0.004445 USD/GB-h; NAT 0.045 USD/h e IPv4 0.005 USD/h.
`4*(0.5*0.04048+1*0.004445)+0.045+0.005 = 0.14874 USD/h`.

| Sesión | Compute + NAT + IPv4, USD |
| --- | ---: |
| 4 horas | 0.59 |
| 24 horas | 3.57 |
| 730 horas | 108.58 |

No incluye RDS, Atlas, JetStream externo, NAT por GB, transferencia, S3/ECR,
CloudWatch, secretos, backups, impuestos ni costos persistentes tras apagar.
La operación continua podría consumir el límite de planificación de USD 120
incluso antes de esas partidas. Usar ventanas de demo cortas; comprobar precios
vigentes, créditos elegibles y presupuesto bruto con Pricing Calculator antes
de cualquier cambio. Referencias: [Fargate Pricing](https://aws.amazon.com/fargate/pricing/),
[ejemplo de tarifas AWS](https://aws.amazon.com/solutions/latest/prebid-server-deployment-on-aws/cost1.html),
[VPC Pricing](https://aws.amazon.com/vpc/pricing/).

## Secuencia de adopción (no ejecutada)

1. G1 ratificado, revisión de C-07/C-08, ADR, grants y corte de release.
2. Contrastar inventario/billing real y entregables académicos; aprobar costo.
3. Resolver JetStream y adjuntos; completar imágenes/digests, ARN de secretos,
   red y task definitions específicas. Validar templates localmente.
4. Revisar change set de network y data; crear solo con autorización explícita.
   Migrar y probar conectividad privada desde tareas autorizadas.
5. Crear NAT temporal y tareas únicamente para una sesión aprobada. Verificar
   logs, CPU, TLS, RBAC, Socket.IO, descarga y backup/restore; capturar evidencia.
6. Escalar tareas a cero, retirar NAT/EIP y rutas temporales, verificar cobros
   residuales y preservar backups/exportación. Nada se elimina automáticamente.

Este preflight deja preparados los artefactos de red y la configuración,
no un runtime desplegable ni el cierre de G5.

> Historical Cloudflare Tunnel preparation, superseded for the current demo candidate by [docs/023](../../docs/023.Temporary-AWS-Demo.md), which proposes NGINX behind CloudFront and an HTTPS ALB. This historical template is not the current deployment topology and must not be deployed as-is.
