import { query, getPool } from '../src/lib/db';

async function main() {
  const tables = await query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [[
      'business_ownership_claims',
      'business_claim_evidence',
      'business_claim_challenges',
      'business_claim_audit_events',
    ]],
  );
  if (tables.length !== 4) throw new Error(`Expected 4 claim tables, found ${tables.length}`);
  console.log('PASS claim schema exists');
}

main().finally(() => getPool().end());
