import { describe, expect, it, inject } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/infrastructure/config/config.ts';
import { createPool } from '../src/infrastructure/database/pool.ts';

describe('the local edition: one person, no sign-in', () => {
  const start = async () => {
    const pool = createPool(inject('dbUrl'));
    const app = await buildApp({ config: loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }), pool, localUser: true, logger: false });
    return { app, close: async () => (await app.close(), await pool.end()) };
  };

  it('answers without any token', async () => {
    const { app, close } = await start();
    const res = await app.inject({ method: 'GET', url: '/v1/me', headers: { host: 'localhost:8787' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ user: { displayName: 'You' } });
    await close();
  });

  it('refuses a request that names another host, or comes from a web page it does not know', async () => {
    const { app, close } = await start();
    const rebound = await app.inject({ method: 'GET', url: '/v1/me', headers: { host: 'evil.example:8787' } });
    expect(rebound.statusCode).toBe(403);
    const foreign = await app.inject({ method: 'GET', url: '/v1/me', headers: { host: 'localhost:8787', origin: 'https://evil.example' } });
    expect(foreign.statusCode).toBe(403);
    const own = await app.inject({ method: 'GET', url: '/v1/me', headers: { host: '127.0.0.1:8787', origin: 'http://localhost:5173' } });
    expect(own.statusCode).toBe(200);
    await close();
  });
});
