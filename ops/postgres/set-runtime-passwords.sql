-- psql-only. Passwords arrive as task secret environment variables; never pass
-- them in SQL arguments, source, template parameters, logs, or shell history.
\getenv auth_password FIXIT_AUTH_PASSWORD
\getenv tickets_password FIXIT_TICKETS_PASSWORD
\getenv migration_password FIXIT_MIGRATION_PASSWORD
ALTER ROLE fixit_auth_app PASSWORD :'auth_password';
ALTER ROLE fixit_tickets_app PASSWORD :'tickets_password';
ALTER ROLE fixit_migration_owner PASSWORD :'migration_password';
\unset auth_password
\unset tickets_password
\unset migration_password
