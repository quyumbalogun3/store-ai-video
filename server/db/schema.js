/**
 * Schema verification against a live PostgreSQL connection.
 *
 * Answers the operational questions directly from the catalogue:
 *   • does each expected table exist?
 *   • is Row Level Security enabled on it?
 *   • how many policies protect it?
 *
 * `sessions` and `schema_migrations` are intentionally deny-all to clients, so
 * they are expected to have RLS enabled and zero client policies.
 */

export const EXPECTED_TABLES = [
  'profiles',
  'sessions',
  'media_files',
  'generations',
  'advertising_jobs',
  'full_body_presenter_jobs',
  'wallet_transactions',
  'schema_migrations',
];

/* Tables a browser session must never read across users. */
export const USER_SCOPED_TABLES = [
  'profiles',
  'media_files',
  'generations',
  'advertising_jobs',
  'full_body_presenter_jobs',
  'wallet_transactions',
];

const TABLES_SQL = `
  select c.relname as name, c.relrowsecurity as rls
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r'
`;

const POLICIES_SQL = `
  select tablename, count(*)::int as policies
    from pg_policies
   where schemaname = 'public'
   group by tablename
`;

/**
 * @param {(text: string, params?: unknown[]) => Promise<{rows: any[]}>} run
 */
export function createSchemaInspector(run) {
  return async function describeSchema() {
    const [{ rows: tableRows }, { rows: policyRows }] = await Promise.all([
      run(TABLES_SQL),
      run(POLICIES_SQL),
    ]);

    const present = new Map(tableRows.map((row) => [row.name, row.rls === true]));
    const policies = new Map(policyRows.map((row) => [row.tablename, Number(row.policies)]));

    const tables = {};
    for (const name of EXPECTED_TABLES) {
      tables[name] = {
        exists: present.has(name),
        rls: present.get(name) === true,
        policies: policies.get(name) ?? 0,
      };
    }

    const missing = EXPECTED_TABLES.filter((name) => !tables[name].exists);
    const rlsMissing = USER_SCOPED_TABLES.filter((name) => tables[name].exists && !tables[name].rls);
    const unpoliced = USER_SCOPED_TABLES.filter(
      (name) => tables[name].exists && tables[name].rls && tables[name].policies === 0,
    );

    return {
      ready: missing.length === 0,
      missing,
      rls: {
        ok: rlsMissing.length === 0,
        missing: rlsMissing,
        policiesMissing: unpoliced,
      },
      tables,
    };
  };
}
