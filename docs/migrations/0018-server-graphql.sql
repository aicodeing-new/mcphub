-- GraphQL server configuration was introduced in v1.3.10. Existing servers
-- retain NULL when the deployment runs with DB_SYNCHRONIZE=false.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS graphql text;
