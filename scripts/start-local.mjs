// `npm start`: everything on this computer, nothing to configure. A local Postgres (kept in server/.data), its tables, the API and the web
// app. No account and no sign-in. An AI key is optional: put GEMINI_API_KEY in .env to turn the AI features on.
import { spawn } from 'node:child_process';
import pg from 'pg';

const DB_PORT = Number(process.env.DEV_DB_PORT ?? 54329);
// These win over anything in .env, so the local app never talks to a hosted database by accident.
const env = { ...process.env, DATABASE_URL: `postgres://tinker:tinker@localhost:${DB_PORT}/tinker`, DATABASE_SSL: 'off', HOST: '127.0.0.1', PORT: '8787', NODE_ENV: 'development', DEV_DB_PORT: String(DB_PORT) };
const children = [];
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGINT');
  setTimeout(() => process.exit(code), 1500);
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());

function run(args, extra = {}) {
  const child = spawn('npm', args, { env: { ...env, ...extra }, stdio: 'inherit', shell: true });
  children.push(child);
  return child;
}
const finished = (child) => new Promise((resolve) => child.on('exit', resolve));
// Ready means it answers a query: the port opens while Postgres is still starting or recovering.
async function answers(database) {
  const client = new pg.Client({ connectionString: `postgres://tinker:tinker@localhost:${DB_PORT}/${database}`, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    await client.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (!(await answers('tinker'))) {
  run(['run', 'dev:db', '-w', '@tinker/server']).on('exit', (code) => stop(code ?? 1));
  for (let i = 0; i < 180 && !(await answers('tinker')); i++) await new Promise((r) => setTimeout(r, 500));
}

const migrated = await finished(run(['run', 'db:migrate', '-w', '@tinker/server']));
if (migrated !== 0) {
  console.error('Could not prepare the local database (see the messages above).');
  stop(1);
} else {
  run(['run', 'dev:api']).on('exit', (code) => stop(code ?? 1));
  run(['run', 'dev']).on('exit', (code) => stop(code ?? 1));
}
