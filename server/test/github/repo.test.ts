import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { reviewDiagram } from '@tinker/shared';
import type { DiagramDoc } from '../../src/modules/diagrams/domain/index.ts';
import { buildAliases, executePlan } from '../../src/modules/ai/domain/plan.ts';
import { composeServices, detectSystem } from '../../src/modules/github/repo-detect.ts';
import { planFromRepo } from '../../src/modules/github/repo-plan.ts';
import { RepoError, chooseFiles, createRepoReader, parseRepoRef, type RepoSnapshot } from '../../src/modules/github/repo-reader.ts';

const empty = (): DiagramDoc => ({ graph: { nodes: [], edges: [] }, presentation: { nodes: {}, edges: {} } }) as unknown as DiagramDoc;

const shop = (): RepoSnapshot => ({
  owner: 'acme',
  repo: 'shop',
  branch: 'main',
  description: null,
  language: 'TypeScript',
  paths: ['package.json', 'docker-compose.yml', 'services/orders/package.json', 'services/payments/package.json', 'apps/web/package.json', 'README.md'],
  files: {
    'package.json': '{"dependencies":{"express":"4","pg":"8","ioredis":"5","stripe":"14","kafkajs":"2","@aws-sdk/client-s3":"3"}}',
    'docker-compose.yml': 'services:\n  db:\n    image: postgres:16\n  cache:\n    image: redis:7\n  orders:\n    build: ./services/orders\n  payments:\n    build: ./services/payments\n  web:\n    build: ./apps/web\n',
  },
  truncated: false,
});

describe('reading a repository reference', () => {
  it.each([
    ['build the design from https://github.com/vercel/next.js please', 'vercel', 'next.js'],
    ['map github.com/acme/shop.git', 'acme', 'shop'],
    ['analyse github acme/shop', 'acme', 'shop'],
    ['import https://github.com/acme/shop/tree/main/services', 'acme', 'shop'],
  ])('%s', (text, owner, repo) => {
    expect(parseRepoRef(text)).toEqual({ owner, repo });
  });
  it('ignores text that is not a repository', () => {
    expect(parseRepoRef('connect Orders to Billing')).toBeNull();
    expect(parseRepoRef('see github.com')).toBeNull();
  });
  it('chooses a few small manifest files, nearest the root first', () => {
    const picked = chooseFiles([
      { path: 'node_modules/x/package.json', size: 10 },
      { path: 'services/a/package.json', size: 10 },
      { path: 'package.json', size: 10 },
      { path: 'huge/package.json', size: 5_000_000 },
      { path: 'src/index.ts', size: 10 },
      { path: 'infra/main.tf', size: 10 },
    ]);
    expect(picked).toEqual(['package.json', 'infra/main.tf', 'services/a/package.json']);
  });
});

describe('detecting the system in a repository', () => {
  it('finds the services, stores, queue, storage and third parties in the files', () => {
    const names = detectSystem(shop()).components.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['PostgreSQL Database', 'Redis Cache', 'Kafka', 'File Storage', 'Stripe', 'Orders Service', 'Payments Service', 'Web Client']));
  });
  it('reads Compose services', () => {
    expect(composeServices('services:\n  db:\n    image: postgres:16\n  api:\n    build: .\nvolumes:\n  x:\n')).toEqual([
      { name: 'db', image: 'postgres:16', build: false },
      { name: 'api', image: null, build: true },
    ]);
  });
  it('a repository with nothing recognisable gives nothing', () => {
    expect(planFromRepo(empty(), { ...shop(), paths: ['README.md'], files: { 'README.md': '# hi' } })).toBeNull();
  });
});

describe('the plan from a repository', () => {
  it('adds the components, connects them the normal way, and the result has no wrong connections', () => {
    const plan = planFromRepo(empty(), shop())!;
    expect(plan.question).toMatch(/I read acme\/shop/);
    expect(plan.question).toMatch(/Do that\?$/);
    const done = executePlan(empty(), plan.steps, buildAliases(empty()), () => randomUUID());
    if (!done.ok) throw new Error(JSON.stringify(done));
    expect(done.doc.graph.edges.length).toBeGreaterThan(3);
    expect(reviewDiagram(done.doc.graph, []).filter((f) => f.rule === 'connection' && f.severity === 'high').map((f) => f.title)).toEqual([]);
    expect(plan.question).toMatch(/I assumed .*API Gateway/); // what the repository does not say is marked as assumed
  });
  it('reuses components the diagram already has', () => {
    const base = executePlan(empty(), planFromRepo(empty(), shop())!.steps, buildAliases(empty()), () => randomUUID());
    if (!base.ok) throw new Error('setup');
    const again = planFromRepo(base.doc as unknown as DiagramDoc, shop());
    expect(again === null || again.steps.every((s) => s.type !== 'ADD_NODE')).toBe(true);
  });
});

describe('the repository reader', () => {
  const fake = (routes: Record<string, { status?: number; body: unknown }>): typeof fetch =>
    (async (url: string) => {
      const hit = Object.entries(routes).find(([k]) => String(url).startsWith(k));
      const r = hit?.[1] ?? { status: 404, body: '' };
      return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200 });
    }) as unknown as typeof fetch;

  it('reads the file list and the chosen files, and only calls GitHub', async () => {
    const calls: string[] = [];
    const base = fake({
      'https://api.github.com/repos/acme/shop/git/trees': { body: { tree: [{ path: 'package.json', type: 'blob', size: 20 }, { path: 'src/a.ts', type: 'blob', size: 5 }] } },
      'https://api.github.com/repos/acme/shop': { body: { default_branch: 'main', language: 'TypeScript', description: 'x', size: 100 } },
      'https://raw.githubusercontent.com/acme/shop/main/package.json': { body: '{"dependencies":{"express":"4"}}' },
    });
    const reader = createRepoReader({ fetchImpl: ((u: string, i?: RequestInit) => (calls.push(String(u)), base(u, i))) as typeof fetch });
    const snap = await reader({ owner: 'acme', repo: 'shop' });
    expect(Object.keys(snap.files)).toEqual(['package.json']);
    expect(snap.paths).toEqual(['package.json', 'src/a.ts']);
    expect(calls.every((c) => c.startsWith('https://api.github.com/') || c.startsWith('https://raw.githubusercontent.com/'))).toBe(true);
  });
  it('says plainly when a repository is missing, private or rate limited', async () => {
    const missing = createRepoReader({ fetchImpl: fake({}) });
    await expect(missing({ owner: 'a', repo: 'b' })).rejects.toMatchObject({ kind: 'not_found' });
    const limited = createRepoReader({ fetchImpl: fake({ 'https://api.github.com': { status: 403, body: '' } }) });
    await expect(limited({ owner: 'a', repo: 'b' })).rejects.toBeInstanceOf(RepoError);
  });
});
