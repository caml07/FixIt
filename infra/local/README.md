# FixIt — integración local de los servicios

Entorno desechable para validar la aplicación integrada (candidato 0.7.0) con los servicios reales. No usa AWS, bases compartidas ni cuentas institucionales. Solo datos sintéticos.

## Requisitos y arranque (solo entorno nuevo)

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

Preferir el perfil aislado verification para pruebas mutantes. Para el demo migrado, solo comprobaciones autorizadas, sin cambiar cuentas nominales. El smoke Chromium confía en la clave pública del certificado; definir FIXIT_CHROMIUM_PATH si hace falta.

| Script (infra/local/) | Alcance |
| --- | --- |
| browser-smoke.mjs | Reporter, evidencia PNG, edición, claim, reasignación, chat, cierre, permisos y outbox |
| admin-browser-smoke.mjs | Demo autorizado: cuenta ficticia nueva, activación, reset, desactivación/reactivación y cambio personal; deja la cuenta de prueba desactivada |
| swagger-browser-smoke.mjs | Referencia pública sin internos |
| red-team-smoke.mjs | 26 comprobaciones HTTPS, dos cuentas ficticias, sin mutación exitosa |
| security-load-smoke.mjs | 14 negativas + 60 lecturas en 20 s, no Admin |
| rate-limit-smoke.sh | NGINX desechable sin red externa: límites, spoof, Retry-After, recuperación |
| verification-load.mjs / verification-gateway.mjs | Perfil verification exclusivo: carga HTTPS/WSS y caída controlada de Tickets |

Configurar FIXIT_LOCAL_STATE al runtime correcto, NODE_EXTRA_CA_CERTS="$FIXIT_LOCAL_STATE/certs/ca.crt" y FIXIT_LOCAL_PROFILE para scripts que lo admiten. Los de Admin y Swagger se diseñaron para demo 8443; no dirigirlos a otros perfiles sin revisar su guard. Revisar capturas en runtime/evidence antes de compartir. [019](../../docs/019.Local-Verification.md) contiene métricas, cobertura, guion y límites.

### Protección contra solicitudes excesivas

Ver [C-07/C-08](../../docs/010.G1-Contracts.md#043-propuesta-de-eduardo-para-ratificar-c-07-y-c-08-29-nov). No saturar el demo ni confiar en IP suministrada por cliente. La blocklist local es sintética; para producción revisar [fuente SecLists](../../docs/018.Auth-Handoff.md), TLS, grants y proxy.

## Detener y reanudar

Verificar inventario, etiquetas, red y puertos según [HANDOFF](../../HANDOFF.md). Para un perfil existente, iniciar PostgreSQL, Mongo, NATS, Auth, Tickets, Chat, NGINX, comprobando salud y certificado antes de acceder. Detener en orden inverso con podman stop --time 30 y comprobar salidas limpias. No repetir start.sh ni reseedear sobre recursos existentes. No ejecutar down -v, rm -v, prune ni reset. Los perfiles comparten localhost: las cookies no se aíslan por puerto, usar contextos de navegador separados.

### Swagger UI (G4)

https://localhost:8443/api-docs/ sirve OpenAPI público generado por build (se filtran operaciones internas de la versión actual); excluye internos/serviceBearer, solo consulta sin Try it out/CDN/validador remoto. No habilitar en Cloud sin revisión. Dependency RFC: swagger-ui-dist@5.36.0 Apache-2.0, devDependency fijada, LICENSE/NOTICE y SCARF_ANALYTICS=false; audit high PASS en corte registrado. [RFC completo](https://github.com/caml07/FixIt/blob/6c5137a/infra/local/README.md).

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

Migración autorizada y verificada; cinco volúmenes nombrados, imágenes/credenciales originales, siete contenedores originales preservados detenidos. Ver [019](../../docs/019.Local-Verification.md) para hashes y límites y [HANDOFF](../../HANDOFF.md) para inventario. Generación 01 incompleta: no restaurar. No repetir demo-migrate.py backup/stage/cutover sobre el demo migrado.

Comprobación de la copia actual, con demo activo y permiso para dos logins sintéticos (no crea tickets):

```sh
export PATH="$PWD/.gate2-work/bin:$PATH"
state="$PWD/.gate2-work/demo-migrated/runtime"
curl --cacert "$state/certs/ca.crt" -fsS https://localhost:8443/health
NODE_EXTRA_CA_CERTS="$state/certs/ca.crt" node infra/local/demo-verify.mjs api fixit-integration "$state"
python3 infra/local/demo-migrate.py verify demo-20261129-02
```

**Rollback manual no probado:** autorizar ventana, respaldar estado actual y reconciliar todas las escrituras posteriores. Confirmar IDs originales con manifest privado, etiquetas/red y los siete rollback detenidos. Detener demo (ingreso/escritores primero); renombrar actuales a prefijo de reserva libre, después rollback a nombres fixit-integration-*. No borrar recursos. Iniciar en orden de dependencias; verificar salud, permisos y TLS con runtime original. Si falla un rename, inventariar nombres/IDs antes de continuar. Nunca iniciar ambos demos. [Procedimiento e inventario históricos completos](https://github.com/caml07/FixIt/blob/6c5137a/infra/local/README.md#-migraci%C3%B3n-del-demo-heredado-29-nov-2026-ejecutada).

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


## Recuperación operativa de JetStream (propuesta C-06)

Solo para operador autorizado; no ejecutar contra demo/Cloud sin ventana y backup. Usar consola PG del owner y diagnóstico seguro, no credenciales de runtime. No imprimir payload ni secretos.

- Revisar logs de Tickets: "Outbox retry budget exhausted" y "Outbox events require operator recovery". Consultar ID, ticket_id, aggregate_version, attempts de tickets.outbox donde published_at IS NULL y attempts >= 20; contar filas y antigüedad. El umbral cuenta fallos persistidos, no intentos perdidos por desconexión DB. No se reinicia al reiniciar contenedor.
- Resolver causa (broker/TLS/token/red o formato inválido). Para formato, contrastar ticket y timeline y reconstruir solo envelope contractual con los mismos eventId/aggregateVersion, en revisión coordinada; no corregir a ciegas, borrar ni marcar publicado. Si no hay evidencia suficiente, conservar fila y escalar a Valeria/integración. Un ID ya publicado no se debe reutilizar con contenido arbitrariamente distinto.
- Tras reparar y confirmar que no está publicada, reactivar **una fila** mediante transacción del owner y condición id/version/attempts >= 20 AND published_at IS NULL; fijar attempts=0 y conservar ID. Verificar ACK y published_at no nulo, orden del agregado, siguientes filas y proyección autoritativa de Chat. Si no recupera, detener intervención y registrar causa. No reset masivo.
- Chat: revisar log de TERM inválido y de "Chat ticket event delivery exhausted"; comparar durable/stream y versión autoritativa. Restaurar dependencia; esperar snapshot de 60 s o reiniciar solo Chat en ventana aprobada. Comprobar REST y permisos, no exigir replay de avisos. Para monitoreo de producción, añadir avisos JetStream MaxDeliver/TERM a logs centralizados; si proceso muere antes de observar última entrega, diagnóstico local no garantiza alerta. No borrar durable/stream como solución rutinaria.
- Umbral 20 y procedimiento aprobados por Eduardo el 30 nov; confirmar con Rina y Valeria antes de adopción conjunta. No DLQ, automatismo de reparación ni servicio nuevo.
