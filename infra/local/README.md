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

La URL es `https://localhost:8443`. La CA local y las cuentas sintéticas se generan en `.gate2-work/local-stack/runtime/`; consultar `accounts.json` localmente para iniciar sesión. Las credenciales no se deben copiar al repositorio ni compartir. La CA y los certificados tienen una vigencia de siete días. No instalar la CA globalmente; el smoke de Chromium confía solo en la clave pública del certificado del gateway.

NGINX es el punto de entrada HTTPS/WSS. Los servicios y MongoDB se comunican por una red privada de Podman. PostgreSQL y NATS tienen puertos aleatorios ligados a loopback para migraciones y aprovisionamiento. El gateway también se liga únicamente a loopback. PostgreSQL y MongoDB usan credenciales generadas; NATS usa TLS y un token de prueba. El token compartido para aprovisionamiento y publicación es exclusivo de este entorno, no una propuesta de producción.

## Verificación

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

`FIXIT_LOCAL_PROFILE=recovery sh infra/local/start.sh` crea una segunda instancia en `https://localhost:9443`, red y cuentas propias, sin tocar el demo de 8443. Los nuevos arranques usan volúmenes nombrados para PG, Mongo, NATS y adjuntos. El demo existente de antes de este cambio NO ha sido migrado a esos volúmenes: conservar sus contenedores y no recrearlo sin un plan de migración.

```sh
export FIXIT_LOCAL_PROFILE=recovery
export FIXIT_LOCAL_STATE="$PWD/.gate2-work/recovery/runtime"
export NODE_EXTRA_CA_CERTS="$FIXIT_LOCAL_STATE/certs/ca.crt"
node infra/local/browser-smoke.mjs
node infra/local/recovery-smoke.mjs
```

El segundo script comprueba etiquetas y volúmenes del perfil recovery, conserva los volúmenes al recrear Tickets, PG, Mongo y NATS, compara ticket, timeline, historial y SHA-256 del adjunto, comprueba la sesión previa y el estado durable de JetStream y outbox. Luego ejecuta 300 lecturas durante 30 segundos con cinco usuarios sintéticos; no es saturación. Si falla la recreación, inspeccionar únicamente los contenedores/volúmenes de recovery. El gateway puede devolver 504 durante la caída: no se pretende uniformidad de errores ni disponibilidad ininterrumpida. Las cifras de recuperación se miden desde la recreación hasta la primera operación exitosa, no incluyen todo el tiempo de parada. No demuestra restauración desde backups, pérdida de disco ni despliegue multiinstancia.

Para detener conservando datos: `podman stop fixit-recovery-nginx fixit-recovery-chat fixit-recovery-tickets fixit-recovery-auth fixit-recovery-nats fixit-recovery-mongo fixit-recovery-postgres`. Para reanudar: iniciar esos mismos contenedores en orden inverso y esperar disponibilidad; no ejecutar start.sh de nuevo contra recursos existentes. Los certificados locales caducan en siete días.
