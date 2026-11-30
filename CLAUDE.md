# FixIt · COP3851 agent instructions

Read [AGENTS.md](AGENTS.md) before changing FixIt. Use the [project status and gate board](docs/011.Gates.md) for branch references, assigned responsibilities, and outstanding decisions.

Validate and commit the [OpenAPI contract](docs/openapi.json), the 3NF PostgreSQL schema, and applicable foreign-key migrations before generating the related controllers. Keep controllers on implementation branches. Match OpenAPI endpoint signatures, authentication, payloads and responses exactly. Enforce row-level access by authenticated ownership, current assignment, role and resource state. Use SQL parameters or ORM bindings for every untrusted value. Set authentication cookies to `HttpOnly`, `Secure` and `SameSite=Strict`. Follow [G1](docs/010.G1-Contracts.md) for permissions and service boundaries and [the CI workflow](docs/016.CI-Team-Workflow.md) for execution and evidence. Record tests at the revision that ran them and obtain explicit authorization for Git publication or infrastructure work.

See the [COP3851 Contract-First specification](docs/references/COP3851_Capstone_2026-11-11.md).
