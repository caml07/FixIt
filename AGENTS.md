# FixIt · Reglas para agentes

Lee el [tablero de estado y gates](docs/011.Gates.md) para confirmar el corte, responsables y pendientes. Abre el [índice](docs/000.INDEX.md) para las fuentes de la tarea y [CI y colaboración](docs/016.CI-Team-Workflow.md) antes de preparar una entrega.

- **Contract First.** Lee el [contrato](docs/openapi.json), [G1](docs/010.G1-Contracts.md) y [datos](docs/database/README.md) antes de editar una interfaz. Valida OpenAPI, Prisma y las migraciones SQL aplicables y regístralos en un commit anterior a generar los controladores. Mantén los controladores alineados con las firmas y respuestas del contrato. Coordina payloads, permisos, eventos y migraciones con sus responsables. Conserva las migraciones aplicadas.
- **Ámbito.** Mantén los controladores en ramas de implementación y conserva `dev` para documentación, contratos y archivos compartidos de soporte. Protege `main`. Coordina cualquier cambio en un módulo ajeno.
- **Seguridad.** Valida la sesión opaca en Auth y autoriza por rol, ownership, asignación y estado en cada operación protegida, incluidos Socket.IO y descargas. Aplica CSRF ligado a la sesión y valida Origin. Mantén las rutas internas privadas y la confianza global en proxies desactivada. Usa consultas parametrizadas y datos sintéticos.
- **Herramientas.** Selecciona la ruta con CamRoute. Usa [fixit-contract-first](.agents/skills/fixit-contract-first/SKILL.md) para contratos y [fixit-ci-handoff](.agents/skills/fixit-ci-handoff/SKILL.md) para verificaciones y entregas. Presenta un Dependency RFC antes de añadir una dependencia backend.
- **Verificación.** Ejecuta los checks aplicables de [016](docs/016.CI-Team-Workflow.md). Registra el comando, resultado, revisión y pendientes. Usa entornos desechables y mantén los secretos fuera del repositorio y de los logs.
- **Autorización humana.** Pide autorización explícita para commit, push, merge, despliegue, recursos Cloud, gasto o acceso a datos reales. Conserva los datos y volúmenes de demo durante verificaciones.

[CLAUDE.md](CLAUDE.md) cumple el requisito de archivo raíz de [COP3851](docs/references/COP3851_Capstone_2026-11-11.md).
