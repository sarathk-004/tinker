/**
 * Give one person their AI allowance back for today (operator tool).
 *   npm run reset:ai-usage -w @tinker/server -- person@example.com
 * Removes today's usage rows for that person and takes the same amount off the service-wide count, so the global budget stays honest.
 * Prints counts only.
 */
import { loadConfig } from '../src/infrastructure/config/config.ts';
import { createPool } from '../src/infrastructure/database/pool.ts';

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error('usage: reset-ai-usage.ts <email>');
  process.exit(2);
}
const config = loadConfig({ ...process.env, NODE_ENV: process.env.NODE_ENV ?? 'development', AI_KEY_MODE: process.env.AI_KEY_MODE ?? 'server' });
if (!config.databaseUrl) {
  console.error('DATABASE_URL must be set.');
  process.exit(2);
}
const pool = createPool(config.databaseUrl, { mode: config.databaseSsl, caFile: config.databaseSslCaFile });
const today = `(now() AT TIME ZONE 'UTC')::date`;
const user = await pool.query<{ id: string }>(`SELECT id::text FROM users WHERE lower(email) = $1`, [email]);
if (user.rows.length === 0) {
  console.error('No account with that email.');
  await pool.end();
  process.exit(1);
}
const id = user.rows[0]!.id;
const removed = await pool.query<{ kind: string; count: number }>(`DELETE FROM usage_daily WHERE scope = $1 AND day = ${today} RETURNING kind, count`, [id]);
for (const r of removed.rows) {
  await pool.query(`UPDATE usage_daily SET count = GREATEST(0, count - $1) WHERE scope = 'GLOBAL' AND day = ${today} AND kind = $2`, [r.count, r.kind]);
}
await pool.end();
console.log(removed.rows.length === 0 ? 'Nothing used today; nothing to reset.' : `Reset: ${removed.rows.map((r) => `${r.kind} ${r.count} -> 0`).join(', ')}`);
