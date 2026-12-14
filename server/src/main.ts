import { buildApp } from './app.ts';
import { ConfigError, loadConfig, type Config } from './infrastructure/config/config.ts';
import { createPool } from './infrastructure/database/pool.ts';
import { installProcessGuards } from './infrastructure/process-guards.ts';

function fatal(message: string): never {
  console.error(message);
  process.exit(1);
}

function loadOrExit(): Config {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) fatal(error.message);
    throw error;
  }
}

async function main(): Promise<void> {
  const config = loadOrExit();
  if (!config.databaseUrl) fatal('Invalid configuration:\n  - DATABASE_URL: is required to start the API (npm start sets it up for you)');
  // There is no sign-in, so the API must never be reachable from another machine.
  if (!['127.0.0.1', 'localhost', '::1'].includes(config.host)) fatal('Invalid configuration:\n  - HOST: must be 127.0.0.1, localhost or ::1 (this app has no sign-in)');

  const pool = createPool(config.databaseUrl, { mode: config.databaseSsl, caFile: config.databaseSslCaFile });
  try {
    await pool.query('SELECT 1');
  } catch {
    fatal('Cannot connect to the database. Start everything with npm start.');
  }

  const app = await buildApp({ config, pool, localUser: true });

  installProcessGuards(async () => {
    await app.close();
    await pool.end();
  });

  await app.listen({ host: config.host, port: config.port });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
