# FixIt — integración local de los servicios

Entorno desechable para validar el contrato 0.6.0 con los servicios reales. No usa AWS, bases compartidas ni cuentas institucionales. Solo datos sintéticos.

## Requisitos y arranque

Podman, OpenSSL, curl, Node.js 24 y npm. Desde la raíz del repositorio, instalar las dependencias y preparar los artefactos:

```sh
npm ci
(cd services/tickets && npm ci)
(cd services/chat && npm ci)
(cd apps/web && npm ci && npm run build)
podman build -t localhost/fixit-integration-auth -f services/auth/Dockerfile .
podman build -t localhost/fixit-integration-tickets -f services/tickets/Dockerfile services/tickets
podman build -t localhost/fixit-integration-chat -f services/chat/Dockerfile services/chat
sh infra/local/start.sh
```

La URL es `https://localhost:8443`. Un arranque nuevo genera CA y cuentas en `.gate2-work/local-stack/runtime/`. El demo existente fue migrado el 29 nov y utiliza `.gate2-work/demo-migrated/runtime/`; consultar su `accounts.json` localmente. No ejecutar start.sh sobre el demo existente. Las credenciales no se deben copiar al repositorio ni compartir. La CA y los certificados tienen una vigencia de siete días. No instalar la CA globalmente; el smoke de Chromium confía solo en la clave pública del certificado del gateway.

NGINX es el punto de entrada HTTPS/WSS. Los servicios y MongoDB se comunican por una red privada de Podman. PostgreSQL y NATS tienen puertos aleatorios ligados a loopback para migraciones y aprovisionamiento. El gateway también se liga únicamente a loopback. PostgreSQL y MongoDB usan credenciales generadas; NATS usa TLS y un token de prueba. El token compartido para aprovisionamiento y publicación es exclusivo de este entorno, no una propuesta de producción.

## Verificación

Para el demo migrado, usar `.gate2-work/demo-migrated/runtime` en lugar de `local-stack/runtime` en los comandos siguientes. Ejecutar los smokes que crean tickets/cuentas solo con autorización; para la comprobación de migración sin crear tickets usar demo-verify.mjs.

```sh
FIXIT_LOCAL_STATE="$PWD/.gate2-work/local-stack/runtime" node infra/local/browser-smoke.mjs
FIXIT_LOCAL_STATE="$PWD/.gate2-work/local-stack/runtime" node infra/local/admin-browser-smoke.mjs
sh infra/local/rate-limit-smoke.sh
FIXIT_LOCAL_STATE="$PWD/.gate2-work/local-stack/runtime" node infra/local/swagger-browser-smoke.mjs
FIXIT_LOCAL_STATE="$PWD/.gate2-work/local-stack/runtime" NODE_EXTRA_CA_CERTS="$PWD/.gate2-work/local-stack/runtime/certs/ca.crt" node infra/local/security-load-smoke.mjs
```

Si Playwright requiere un Chromium instalado por separado, definir `FIXIT_CHROMIUM_PATH` con su ejecutable. El smoke usa cinco sesiones aisladas y la UI real: crea un ticket con PNG sintético, edita mientras está OPEN, rechaza edición obsoleta o posterior al claim, reasigna por Admin y verifica que el agente anterior pierde lecturas, historial y acceso a mensajes nuevos incluso con su socket abierto. El agente nuevo conversa y resuelve; el Reporter cierra sin recarga manual gracias a JetStream y WSS. También verifica timeline, CSRF, aislamiento entre reporters y publicación del outbox. Las capturas quedan en `runtime/evidence/`.

El smoke de administración usa el Admin inicial y crea un Reporter sintético adicional, comprueba la activación obligatoria, denegación de la API administrativa al Reporter, reset con revocación de sesión y desactivación/reactivación. Deja esa cuenta de prueba desactivada; nunca modifica las cuentas existentes ni captura contraseñas temporales. La pantalla real `/users` lista las cuentas desde Auth; solo permite crear Reporter y Support agent, y protege el Admin inicial. Las credenciales emitidas se muestran una vez y no se guardan en almacenamiento del navegador.

El menú de cuenta ofrece Change password a los usuarios activos, incluido Admin. La activación y el cambio personal requieren contraseña actual/temporal, nueva y confirmación idéntica. Cada campo tiene control de visibilidad; las credenciales emitidas están ocultas por defecto. El backend exige CSRF, sesión adecuada, política de contraseña y confirmación; revoca todas las sesiones al cambiarla. El smoke verifica el menú Admin sin cambiar su contraseña y el cambio completo de una cuenta sintética. Para reasignar, abrir un ticket ASSIGNED o IN_PROGRESS como Admin y seleccionar Details & activity → Reassign agent; OPEN exige claim previo y CLOSED no admite reasignación. Solo agentes activos distintos del asignado son elegibles.

### Protección contra solicitudes excesivas

NGINX limita las solicitudes API y handshakes Socket.IO por IP TCP observada (60/s, ráfaga adicional de 120) y aplica un presupuesto colectivo más estricto al login (5/s, ráfaga adicional de 20). Devuelve `429` JSON con `Retry-After: 2` como espera orientativa; no bloquea estáticos ni health. Auth separa 20 intentos no exitosos de login por identificador de correo normalizado en 15 minutos (HMAC, incluso si no existe la cuenta); las respuestas exitosas se descuentan. Una cuota colectiva de 120 solicitudes de login por minuto por peer acota el trabajo y la rotación de identificadores. La administración tiene 60 operaciones por usuario Admin autenticado en 15 minutos, y la activación conserva su cuota por usuario. `Retry-After` original llega al navegador. React deshabilita temporalmente Sign in, limpia la contraseña y presenta cuenta regresiva; no reintenta automáticamente. Recargar puede eliminar el contador visual, pero no reinicia el límite del servidor.

`rate-limit-smoke.sh` valida NGINX con un upstream sintético en un contenedor separado sin red externa, sin cuentas ni secretos del stack; comprueba ambas cuotas, rechazo, cabeceras de IP no confiables, preservación de `Retry-After` del upstream y recuperación. No realizar pruebas de saturación contra el stack compartido. No confundir los presupuestos de conexión HTTP con el límite de mensajes Socket.IO de Chat.

Limitación local: Podman/NGINX pueden compartir una IP observada entre clientes; Auth todavía identifica el salto NGINX como su peer, no al cliente original. El límite individual evita que agotar la cuota de un correo bloquee a los demás, salvo si se agota un presupuesto colectivo. Una persona que conoce el correo de otra aún puede inducir un bloqueo temporal de ese identificador. Los valores son provisionales, sujetos a carga G2 y revisión de Rina. No habilitar `trust proxy` indiscriminadamente ni confiar en X-Forwarded-For de Internet. Antes de Cloud, revisar la topología Cloudflare→NGINX→Auth, contadores distribuidos y mitigación de abuso dirigido. Los contadores actuales son locales al proceso/gateway; no son un firewall DDoS ni un bloqueo permanente de cuenta.

## Detener

Para detener exclusivamente este stack sin borrar datos:

```sh
podman stop fixit-integration-nginx fixit-integration-chat fixit-integration-tickets fixit-integration-auth fixit-integration-nats fixit-integration-mongo fixit-integration-postgres
```

El script de arranque rechaza una ejecución si detecta el entorno anterior. Para recrearlo, primero revisar que los contenedores y datos son exclusivamente los de esta prueba y retirar el stack y su directorio runtime; no eliminar otros contenedores, volúmenes o bases.

## Alcance y límites

- Mantiene el contrato de acceso: los tickets disponibles muestran su resumen y la acción Claim; los detalles se consultan después de obtener la asignación.
- El certificado público de NATS debe ser legible por los usuarios no privilegiados de Tickets y Chat. Si TLS falla, el outbox conserva eventos pendientes y reintenta; no desactivar la validación del certificado. Chat reintenta el consumo y reconstruye el estado desde el snapshot autorizado.
- La blocklist es sintética. Para producción, usar la fuente SecLists aprobada y revisar la configuración de red, roles, rate limiting por IP y certificados.
- No se valida aquí Cloudflare, AWS, recuperación ante fallos del entorno desplegado ni capacidad de producción.

El smoke HTTP de seguridad/carga usa únicamente las tres cuentas sintéticas `reporter`, `other`, `agent` existentes y un ticket de prueba propio del Reporter. No usa Admin, no crea tickets ni cambia contraseñas. Ejecuta 14 verificaciones negativas y 20 rondas de tres lecturas simultáneas, una ronda por segundo; registra códigos y percentiles, no credenciales ni contenidos. No representa una prueba de saturación ni certifica capacidad de producción. Si se cambia la contraseña de Admin, el archivo de credenciales inicial queda obsoleto; no restablecerlo automáticamente.

### Swagger UI (G4)

`https://localhost:8443/api-docs/` muestra la referencia pública de OpenAPI 0.6.0 (22 rutas / 25 operaciones). `npm run build` en `apps/web` genera los archivos desde el contrato canónico; no se mantiene una segunda especificación manual. Se omiten `/internal/v1` y el esquema serviceBearer; el portal es de solo lectura, sin Try it out, sin CDN, validador remoto ni persistencia de autorización. NGINX aplica CSP específica y 404 para archivos ausentes. El contrato completo sigue en `docs/openapi.json` para el equipo. No habilitar este portal en Cloud sin revisión explícita de la exposición.

Dependency RFC: `swagger-ui-dist@5.36.0` (Apache-2.0) fijado como devDependency y en lockfile, usado para generar recursos estáticos de documentación sin nuevo servicio. Se conservan LICENSE/NOTICE. Alternativa: HTML manual o CDN; descartadas por duplicación y dependencia externa, respectivamente. `npm audit --audit-level=high` reportó 0 vulnerabilidades. Su dependencia transitiva `@scarf/scarf` tiene postinstall de telemetría; mantener `SCARF_ANALYTICS=false` al instalar (CI configurada; npm local bloqueó ese script). Revisión de dependencia por equipo pendiente.

### Cobertura y evidencia de defensa

Ver [matriz de verificación local](../../docs/019.Local-Verification.md) y ejecutar `sh scripts/ci/check-coverage.sh` desde la raíz con dependencias instaladas y motor Docker compatible. Los resultados quedan fuera de Git.

### Red Team local acotado

Desde la raíz: `FIXIT_LOCAL_STATE="$PWD/.gate2-work/local-stack/runtime" NODE_EXTRA_CA_CERTS="$PWD/.gate2-work/local-stack/runtime/certs/ca.crt" node infra/local/red-team-smoke.mjs`. Usa Reporter y Other sintéticos ya activos y un ticket propio de Reporter; 26 comprobaciones, sin cambiar cuentas/tickets, no imprime credenciales. Complementar con `sh infra/local/rate-limit-smoke.sh` (fixture aislado). No lanzar contra sistemas externos ni confundir con pentest completo.

### Perfil de recuperación y persistencia (G2/G3)

`FIXIT_LOCAL_PROFILE=recovery sh infra/local/start.sh` crea una segunda instancia en `https://localhost:9443`, red y cuentas propias, sin tocar el demo de 8443. Los nuevos arranques usan volúmenes nombrados para PG, Mongo, NATS y adjuntos. El demo existente se migró después a cinco volúmenes nombrados, incluido configdb de Mongo; conservar sus contenedores de rollback (ver sección de migración).

```sh
export FIXIT_LOCAL_PROFILE=recovery
export FIXIT_LOCAL_STATE="$PWD/.gate2-work/recovery/runtime"
export NODE_EXTRA_CA_CERTS="$FIXIT_LOCAL_STATE/certs/ca.crt"
node infra/local/browser-smoke.mjs
node infra/local/recovery-smoke.mjs
```

El segundo script comprueba etiquetas y volúmenes del perfil recovery, conserva los volúmenes al recrear Tickets, PG, Mongo y NATS, compara ticket, timeline, historial y SHA-256 del adjunto, comprueba la sesión previa y el estado durable de JetStream y outbox. Luego ejecuta 300 lecturas durante 30 segundos con cinco usuarios sintéticos; no es saturación. Si falla la recreación, inspeccionar únicamente los contenedores/volúmenes de recovery. El gateway puede devolver 504 durante la caída: no se pretende uniformidad de errores ni disponibilidad ininterrumpida. Las cifras de recuperación se miden desde la recreación hasta la primera operación exitosa, no incluyen todo el tiempo de parada. No demuestra restauración desde backups, pérdida de disco ni despliegue multiinstancia.

Para detener conservando datos: `podman stop fixit-recovery-nginx fixit-recovery-chat fixit-recovery-tickets fixit-recovery-auth fixit-recovery-nats fixit-recovery-mongo fixit-recovery-postgres`. Para reanudar: iniciar esos mismos contenedores en orden inverso y esperar disponibilidad; no ejecutar start.sh de nuevo contra recursos existentes. Los certificados locales caducan en siete días.

### Backup en frío y restore real (G2/G3)

Prueba exclusivamente local con datos sintéticos. No ejecutar sobre el demo,
AWS ni bases compartidas. Python 3.12+, Podman, Node 24 y los artefactos del
stack original. El perfil recovery debe estar activo y sano; reanudarlo según
el apartado anterior si está detenido. Crear una generación nueva de backup
con un identificador distinto y una ruta de evidencia nueva. El smoke Chromium
de recovery puede generar un ticket cerrado y eventos frescos si expiraron los
anteriores (JetStream conserva eventos durante una hora).

Desde la raíz, después de verificar etiquetas y salud del recovery:

```sh
export PATH="$PWD/.gate2-work/bin:$PATH"
umask 077
mkdir -p .gate2-work/backup-verification
export FIXIT_LOCAL_PROFILE=recovery
export FIXIT_LOCAL_STATE="$PWD/.gate2-work/recovery/runtime"
node infra/local/browser-smoke.mjs
NODE_EXTRA_CA_CERTS="$FIXIT_LOCAL_STATE/certs/ca.crt" \
  node infra/local/backup-verify.mjs before .gate2-work/backup-verification/baseline.json
python3 infra/local/backup-restore.py backup recovery-20261129-01
python3 infra/local/backup-restore.py verify recovery-20261129-01
python3 infra/local/backup-restore.py restore recovery-20261129-01
```

El ID y baseline anteriores son ejemplos de una primera ejecución; no
sobrescribir los existentes. El script valida etiquetas, red, montajes y
propietarios exclusivos de los volúmenes del recovery; detiene primero NGINX,
Chat, Tickets y Auth y después NATS, MongoDB y PostgreSQL, exigiendo salida 0.
Exporta cinco volúmenes (incluido el configdb anónimo de Mongo) y configuración
runtime en seis TAR, más manifest con SHA-256, tamaños, imágenes y revisión Git.
No contiene imágenes OCI ni el build de la web; deben permanecer disponibles
localmente en la versión verificada. El certificado CA público se conserva,
pero no su clave privada. La copia incluye credenciales y claves TLS de los
servicios y datos de sesión sintéticos: directorios 0700, archivos 0600,
ignorados por Git. No imprimir, adjuntar ni compartir el contenido.

Restore verifica el manifest antes de crear recursos, importa en cinco volúmenes
nuevos etiquetados `restore` y usa una red propia, imágenes locales por ID y el
origin 10443. No usa el demo, no reseedea y no reutiliza volúmenes originales.
Si existen recursos o el directorio restore, aborta en lugar de sobrescribirlos.
Esperar salud de NGINX y ejecutar:

```sh
export FIXIT_LOCAL_PROFILE=restore
export FIXIT_LOCAL_STATE="$PWD/.gate2-work/restore/runtime"
curl --cacert "$FIXIT_LOCAL_STATE/certs/ca.crt" -fsS https://localhost:10443/health
NODE_EXTRA_CA_CERTS="$FIXIT_LOCAL_STATE/certs/ca.crt" \
  node infra/local/backup-verify.mjs after .gate2-work/backup-verification/baseline.json
node infra/local/browser-smoke.mjs
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s infra/local -p test_backup_restore.py
```

Configurar FIXIT_CHROMIUM_PATH si no existe Chromium de Playwright. El baseline
contiene una cookie temporal: mantener 0600 y fuera de Git. Las cookies del
navegador no se aíslan por puerto; no abrir ambos perfiles en una misma sesión
habitual del navegador. El smoke usa contextos nuevos. La prueba conserva
una sesión previa exclusivamente para verificar integridad del recovery; en
producción se requiere una política explícita de revocación/rotación tras restore.

Para detener solo el restore, verificar que los siete contenedores tienen
`fixit.local-profile=restore`, después:

```sh
podman stop fixit-restore-nginx fixit-restore-chat fixit-restore-tickets fixit-restore-auth fixit-restore-nats fixit-restore-mongo fixit-restore-postgres
```

Conservar los volúmenes y el backup. No reusar el ID ni eliminar los originales.
Retención provisional: conservar manualmente las tres generaciones verificadas
más recientes como mínimo (y cualquier generación necesaria para rollback);
no se automatiza eliminación ni se aplicó borrado. Revisar capacidad de disco
antes de cada generación y acordar retención/cifrado/copias fuera del host antes
de producción. SHA-256 detecta daño accidental, no autentica un manifest que
un atacante pueda reemplazar. Esta prueba no demuestra pérdida del host,
cifrado en reposo, PITR, recuperación sin imágenes locales, RPO/RTO de producción
ni seguridad de respaldos con datos reales.


### Migración del demo heredado (29 nov 2026, ejecutada)

El demo original estaba detenido; con autorización del usuario se inició
únicamente PostgreSQL/Mongo/NATS para capturar el baseline. El gateway y los
escritores se mantuvieron detenidos hasta terminar el backup. No se reseedeó,
rotaron credenciales, tocaron AWS ni eliminaron contenedores o volúmenes. El
script `demo-migrate.py` es de **una sola migración** y rechaza el perfil
migrado y los destinos existentes. No volver a ejecutar sus pasos sobre el
demo actual.

Generación válida: `.gate2-work/backups/demo-20261129-02/` (254067712 bytes,
seis TAR y manifest SHA-256, directorio 0700, archivos 0600). La generación
01 quedó incompleta al detectar configdb vacío; no tiene manifest válido y
no debe restaurarse. El script admite configdb vacío y rechaza archivos
corruptos, rutas inseguras, enlaces y miembros duplicados. El backup incluye
los volúmenes anónimos PG, Mongo data/configdb y exporta /data de NATS y
/var/lib/fixit/attachments de Tickets desde sus capas escribibles detenidas.
La configuración y TLS de servicio se conservaron; la clave privada de la CA
original sigue solo en su runtime original.

Se importaron los cinco volúmenes nuevos `fixit-integration-{postgres,mongo,
mongo-config,nats,attachments}-data`, etiquetados demo. Se compararon todos
los hashes de archivos importados y las ocho tablas PostgreSQL y dos
colecciones MongoDB (incluidos índices); broker última secuencia y ACK 51,
pendientes 0. Los mensajes JetStream anteriores ya habían expirado según
su retención de una hora. Se usaron los IDs de imagen originales, sin
actualizar servicios. La verificación HTTP previa y posterior al cutover
pasó: login Reporter sintético, ticket histórico, mensajes, timeline,
adjunto, rechazo a otro Reporter, outbox 0 y durable. Se generaron y
revocaron sesiones sintéticas para las comprobaciones; no se modificaron
cuentas nominales ni tickets. No se probó una cookie de sesión antigua del
demo, aunque las 84 filas originales coincidieron antes de los logins.

Estado final:

- Demo operativo 8443: siete contenedores `fixit-integration-*`, red
  `fixit-demo-migrated-net`, runtime `.gate2-work/demo-migrated/runtime`.
- Rollback: siete contenedores originales `fixit-demo-rollback-*`, detenidos
  con sus mismos IDs, capas y volúmenes anónimos, red `fixit-integration-net`,
  runtime `.gate2-work/local-stack/runtime`. No iniciarlos junto con el demo.
- Recovery y restore de 9443/10443 sin cambios, detenidos con datos.

Comprobación no destructiva de la copia actual (dos logins sintéticos y
logout, sin crear tickets):

```sh
export PATH="$PWD/.gate2-work/bin:$PATH"
state="$PWD/.gate2-work/demo-migrated/runtime"
curl --cacert "$state/certs/ca.crt" -fsS https://localhost:8443/health
NODE_EXTRA_CA_CERTS="$state/certs/ca.crt"   node infra/local/demo-verify.mjs api fixit-integration "$state"
python3 infra/local/demo-migrate.py verify demo-20261129-02
```

**Rollback manual, no ejecutado:** no volver automáticamente al snapshot
anterior si el demo ya recibió nuevas escrituras. Primero autorizar una
ventana, respaldar el estado actual y reconciliar cualquier cambio posterior.
Confirmar los IDs originales con el manifest privado, que los siete
contenedores rollback están detenidos y que las etiquetas/red del demo
actual son las esperadas. Detener los siete actuales (ingreso y escritores
primero), renombrarlos a un prefijo de reserva libre y luego renombrar los
siete rollback a sus nombres `fixit-integration-*`. No borrar recursos.
Iniciar en orden PostgreSQL, Mongo, NATS, Auth, Tickets, Chat, NGINX; verificar
salud y permisos con el runtime original. Si hay fallo parcial, inventariar
nombres/IDs antes de continuar, no hacer reset, prune ni rm -v.
Los certificados siguen sujetos a su caducidad original.

Los backups de recovery siguen separados. El procedimiento recurrente para
el demo migrado se describe abajo. Sigue pendiente restore integral de nuevas
generaciones, cifrado/off-host y política de revocación post-restore. Esta
migración no certifica RPO/RTO ni cierre formal de G2/G3.

## Perfil verification: carga y seguridad

Aislado en 11443, `fixit-verification-*`, cinco volúmenes nombrados, diez
cuentas ficticias y límites CPU/RAM. Crear solo si no existe:

```sh
podman build --pull=never -t localhost/fixit-verification-chat services/chat
FIXIT_LOCAL_PROFILE=verification sh infra/local/start.sh
export FIXIT_LOCAL_PROFILE=verification
export FIXIT_LOCAL_STATE="$PWD/.gate2-work/verification/runtime"
export NODE_EXTRA_CA_CERTS="$FIXIT_LOCAL_STATE/certs/ca.crt"
export FIXIT_CHROMIUM_PATH=/usr/bin/thorium-browser-avx2
node infra/local/browser-smoke.mjs
node infra/local/red-team-smoke.mjs
node infra/local/verification-load.mjs
node infra/local/verification-gateway.mjs
sh infra/local/rate-limit-smoke.sh
```

El perfil existente se reanuda iniciando postgres, mongo, nats, auth,
tickets, chat, nginx (en ese orden), comprobando salud y vigencia de TLS.
Nunca rerun start.sh contra recursos existentes. Los smokes crean tickets
sintéticos, mensajes y sesiones únicamente en verification; gateway detiene
y reanuda Tickets de ese perfil. Las pruebas de carga guardan métricas sin
secretos; no son pruebas de saturación. Detener en orden inverso al terminar,
conservando volúmenes. Este perfil quedó detenido el 29 nov.

## Backup frío recurrente del demo migrado

Con los siete contenedores detenidos limpiamente, sin otros operadores
arrancando el stack ni cambiando archivos, usar un ID único:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 infra/local/persistent-backup.py backup demo demo-YYYYMMDD-NN
PYTHONDONTWRITEBYTECODE=1 python3 infra/local/persistent-backup.py verify demo demo-YYYYMMDD-NN
```

Para verification, sustituir perfil e ID por verification y
verification-YYYYMMDD-NN. La herramienta falla si hay contenedores activos,
montajes incorrectos, volumen compartido, backup existente o tar inválido.
No detiene, inicia, elimina ni resetea datos; el lock coordina solo instancias
del comando, no otros operadores. Guarda cinco TAR de datos, runtime.tar y
deployment.tar (config NGINX y bundle exacto presente en disco), manifest con
IDs de contenedor/imagen y checksums. La revisión Git es la del árbol al
exportar, no certifica procedencia de cada imagen. Secretos/TLS quedan
privados en el archivo; nunca publicar. Retención manual y sin scheduler:
ejecutar al finalizar una sesión con cambios. Cifrado/off-host y restore
integral del formato nuevo pendientes; no confundir con el restore anterior.
Resultados del 29 nov en [019](../../docs/019.Local-Verification.md).
