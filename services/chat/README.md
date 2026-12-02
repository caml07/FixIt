# Chat local

Implementación del [contrato Chat](../../docs/010.G1-Contracts.md#7-contrato-socketio--chat). La integración completa usa Auth/Tickets reales y NGINX: [runbook](../../infra/local/README.md). El entorno Compose de abajo es exclusivamente el preview aislado con simuladores y Mongo real; no ejecutarlo junto al demo 8443.

## Arranque en contenedores

Desde la raiz del repositorio, con Docker Compose:

```sh
docker compose -f compose.chat.yml up -d --build
```

Con Podman y `uv`, el comando equivalente probado en este entorno es:

```sh
uv tool run --from podman-compose==1.5.0 podman-compose -f compose.chat.yml up -d --build
```

Servicios: Mongo, simuladores Auth/Tickets, Chat y proxy Caddy. Solo el proxy publica `127.0.0.1:8443`. Mongo y las rutas internas no tienen puertos publicados. Mongo conserva mensajes en el volumen `chat-mongo`; no usar `down -v` para parar el entorno.

El origen es `https://localhost:8443`. Caddy genera una CA local. Para conducir la prueba desde Node sin desactivar la validacion TLS:

```sh
podman cp fixit-chat-local_proxy_1:/data/caddy/pki/authorities/local/root.crt /tmp/opencode/fixit-chat-ca.crt
cd services/chat
npm ci
NODE_EXTRA_CA_CERTS=/tmp/opencode/fixit-chat-ca.crt node scripts/smoke.mjs
```

Con Docker, consultar `docker compose -f compose.chat.yml ps -q proxy` y usar ese ID en `docker cp`. El certificado es publico; no copiar la clave de la CA. No hace falta instalar confianza global en el sistema para este test.

El smoke conecta por WSS, se une al ticket ficticio, envia texto, verifica ACK y broadcast, recupera el mensaje por HTTPS y comprueba que `/internal/v1` no se publica. No hay interfaz web ni login real: `/` devuelve 404.

## Fixtures

Ticket: `11111111-1111-4111-8111-111111111111`, inicialmente `ASSIGNED`.

| Cookie ficticia `__Host-fixit_session` | Actor |
| --- | --- |
| `fixture-reporter` | Reporter propietario |
| `fixture-agent` | Agente asignado |
| `fixture-admin` | Admin |
| `fixture-other` | Reporter ajeno, sin acceso |
| `fixture-restricted` | Sesion restringida, sin acceso |

Estas cadenas y el bearer `fixture-service-not-production` son fixtures publicos, no credenciales de personas. Los simuladores solo arrancan con `FIXIT_FIXTURES=1`, en un contenedor separado. No exponer este stack a Internet. Chat obtiene identidad/permisos por HTTP interno; no reconoce tokens ficticios por su cuenta.

## Pruebas

20 pruebas de integración locales, incluida la proyección durable de JetStream y los avisos de mensaje fuera de sala. No se afirma integración de producción.

Desde `services/chat`:

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm audit --audit-level=high
```

`npm test` crea Mongo y NATS JetStream en contenedores desechables con puertos aleatorios ligados a loopback, usa una base aleatoria por escenario y elimina solo sus contenedores al terminar. Requiere Podman; con Docker usar `CONTAINER_ENGINE=docker npm test`. El test de caida detiene y recupera exclusivamente ese contenedor Mongo. Si se proporciona `MONGO_URI`, usar una base de pruebas desechable: se omite la parada del motor externo y no se elimina su almacenamiento.

El runner verifica persistencia tras reiniciar Chat, reintentos concurrentes, conflicto por texto cambiado, revocacion, reasignacion en vuelo, BOLA, limites compartidos por usuario, UTF-8, paginacion, estados de lectura, Origin y caida de dependencias. No reemplaza pruebas con Auth/Tickets reales.

Configuracion local de Chat: `MONGO_URI`, `AUTH_URL`, `TICKETS_URL`, `CHAT_SERVICE_TOKEN`, `PUBLIC_ORIGIN`; opcionales `PORT=4000`, `CHAT_SEND_LIMIT=30`, `CHAT_READ_LIMIT=120`, `INTERNAL_TIMEOUT_MS=3000`. La configuracion de ECS usa `MONGO_HOST`, `MONGO_PORT`, `MONGO_DATABASE`, `MONGO_USERNAME`, `MONGO_PASSWORD` y `MONGO_TLS_CA_PEM`, inyectados mediante Secrets Manager/IAM. Chat construye el URI con credenciales codificadas, exige TLS y valida el host contra la CA privada; la CA se escribe con permisos privados a un directorio temporal y se elimina al apagar o si falla el arranque. No se permiten flags para omitir la validacion TLS. Tokens y contraseñas fuera de Git salvo fixtures. Ventana de limites: 60 segundos, un proceso. Solo transporte WebSocket; el futuro cliente debe usar `transports: ['websocket']`.

## Parar

```sh
uv tool run --from podman-compose==1.5.0 podman-compose -f compose.chat.yml down
```

Con Docker: `docker compose -f compose.chat.yml down`. Ambos conservan volumenes y mensajes.

## Integración y broker

El entorno integrado en `infra/local/` verifica HTTPS/WSS con Auth, Tickets, Chat y React reales. Para habilitar el consumidor, proporcionar `CHAT_NATS_URL` (tls://), `CHAT_NATS_TOKEN` y la CA correspondiente a Node mediante `NODE_EXTRA_CA_CERTS`. Ambos parámetros NATS deben estar presentes o ausentes juntos; sin ellos Chat textual continúa funcionando, sin avisos de Tickets. El stream debe existir; el replay retenido al arranque se silencia (2035f59), Chat crea o recupera el durable `chat-ticket-projection-v1`, reconcilia el snapshot al arrancar y cada 60 s, y conserva una marca monotónica por ticket en Mongo. ACK posterior a persistencia; mensajes inválidos terminan con log seguro y los fallos transitorios tienen hasta diez entregas (reconciliación periódica de estado, sin historial de avisos). La política operativa de fallos permanentes y agotamiento sigue pendiente (C-06). No se afirma entrega linealizable ni exactamente una vez, ni G1/G3/G4 PASS formal. Contadores en memoria, fixtures y CA local son para desarrollo. No se hicieron deploy ni cambios Cloud.

## Prueba local con Auth real

Con Node 24, Docker y OpenSSL, instalar las dependencias en este paquete y en
un checkout de Auth que incluya la migracion vigente. Desde la raiz de Chat:

```sh
FIXIT_AUTH_ROOT=/ruta/al/checkout/auth CONTAINER_ENGINE=docker sh services/chat/scripts/test-real-auth.sh
```

La prueba crea PostgreSQL y MongoDB temporales, aplica las migraciones del
checkout de Auth y comprueba login, envio, historial y rechazo tras logout.
Tickets sigue siendo un simulador: esta prueba no valida autorizacion real de
Tickets, HTTPS en navegador ni JetStream. No utiliza la base configurada por
el usuario. Al terminar elimina los contenedores creados por la prueba.

## Prueba local con Auth y Tickets reales (corte histórico 0.5.0)

Preparar tres checkouts independientes: Chat, Auth y Tickets. Usar Node 24
y dependencias instaladas con `npm ci` en la raiz de Auth, en
`services/tickets` y en `services/chat`. Compilar Tickets con
`npm run build` desde su paquete. Desde la raiz de Chat:

```sh
FIXIT_AUTH_ROOT=/ruta/al/checkout/auth \
FIXIT_TICKETS_ROOT=/ruta/al/checkout/tickets/services/tickets \
CONTAINER_ENGINE=podman sh services/chat/scripts/test-real-auth.sh
```

El runner utiliza PostgreSQL 17 y MongoDB 8 desechables, migraciones reales,
roles SQL separados y cuentas sinteticas. Con `FIXIT_TICKETS_ROOT` definido
no utiliza simuladores: levanta los controladores HTTP de Auth y Tickets y el
servidor Socket.IO de Chat. Si se omite esa variable, conserva la prueba
anterior de Auth real con Tickets simulado.

Verificado localmente el 28 nov 2026 con Auth `37ffc4f`, Tickets
`1d082c3`, Chat basado en `583c4ad` y Node 24.22.3:

- Reporter crea un ticket OPEN; el historial autorizado esta vacio y join
  se rechaza hasta el claim.
- El agente asignado recibe mensajes por WebSocket; los reintentos conservan
  el mismo ACK y no duplican la persistencia.
- Un Reporter ajeno no lee ni entra a la sala.
- Admin reasigna; el agente anterior pierde acceso a historial, envio y
  broadcasts posteriores; el nuevo agente accede al historial existente.
- El cierre conserva historial pero rechaza escrituras; logout revoca la
  sesion y una caida de Tickets bloquea nuevas operaciones de Chat.

Limites: se verifica la integracion de controladores y permisos, no el
arranque productivo completo, NGINX/Cloudflare, navegador, JetStream ni
recuperacion de su proyeccion. No se usaron bases compartidas ni AWS.


## Cloud configuration candidate

The temporary candidate builds from the official MongoDB `8.0.38-noble` image as a private Fargate task, with no persistent volume. The Mongo leaf certificate must have SAN `mongo.fixit.internal` and `127.0.0.1`; the DNS SAN serves Chat, while the loopback IP SAN lets the TLS-verified, loopback-only initialization process create the first root user. Bootstrap binds only to loopback, requires TLS and enables authentication; MongoDB's localhost exception permits creation of the first root user only while no users exist. The initializer then authenticates as root, creates the Chat user, verifies its role, shuts down the bootstrap listener and starts the final `requireTLS`/`--auth` listener. The `fixit_chat_app` database user receives only `readWrite` on `fixit_chat`. Root and application passwords, CA, server certificate and server key come from separate Secrets Manager values, and ECS execution-role policies receive only the Mongo secret ARNs. The security group permits Mongo port 27017 only from Chat.

The task has no EFS volume, so all database files live on Fargate's task-scoped ephemeral storage and are lost when ECS replaces the task. Mongo starts with desired count zero; populate the certificate secrets and review the generated credentials before starting Mongo, wait for it to become healthy, then start Chat. This is synthetic demonstration storage, not a durable database.

The Chat image and tests have not been run against this Mongo image in this Windows environment. The Docker Linux engine is unavailable; WSL access was denied. Typechecking, package tests, image build and CloudFormation semantic validation remain pending. The official Mongo image tag and architecture configuration are recorded in [the temporary AWS readiness page](../../docs/023.Temporary-AWS-Demo.md).
