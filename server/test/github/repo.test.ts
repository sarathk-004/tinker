import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { edgeBasisOf, edgeEvidenceOf } from '@tinker/shared';
import type { DiagramDoc } from '../../src/modules/diagrams/domain/index.ts';
import { buildAliases, executePlan } from '../../src/modules/ai/domain/plan.ts';
import { composeServices, detectSystem } from '../../src/modules/github/repo-detect.ts';
import { hostsIn, parseCompose, parseK8s } from '../../src/modules/github/repo-evidence.ts';
import { planFromRepo } from '../../src/modules/github/repo-plan.ts';
import { RepoError, chooseFiles, createRepoReader, parseRepoRef, type RepoSnapshot } from '../../src/modules/github/repo-reader.ts';

const empty = (): DiagramDoc => ({ graph: { nodes: [], edges: [] }, presentation: { nodePositions: {}, viewport: { x: 0, y: 0, zoom: 1 } } }) as unknown as DiagramDoc;

const COMPOSE = `services:
  db:
    image: postgres:16
  cache:
    image: redis:7
  orders:
    build: ./services/orders
    depends_on:
      - db
      - cache
  payments:
    build: ./services/payments
    environment:
      ORDERS_URL: http://orders:3000
      DATABASE_URL: postgres://pay@db/pay
  web:
    build: ./apps/web
    depends_on:
      payments:
        condition: service_started
volumes:
  data:
`;

const shop = (): RepoSnapshot => ({
  owner: 'acme',
  repo: 'shop',
  branch: 'main',
  description: null,
  language: 'TypeScript',
  paths: ['package.json', 'docker-compose.yml', 'services/orders/package.json', 'services/payments/package.json', 'apps/web/package.json'],
  files: {
    'package.json': '{"workspaces":["services/*","apps/*"],"devDependencies":{"mongoose":"8"}}',
    'docker-compose.yml': COMPOSE,
    'services/orders/package.json': '{"dependencies":{"express":"4","pg":"8","ioredis":"5","kafkajs":"2"}}',
    'services/payments/package.json': '{"dependencies":{"express":"4","stripe":"14"}}',
    'apps/web/package.json': '{"dependencies":{"react":"18"}}',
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
  it('chooses the files that say how the system is wired: Compose and root manifests, then each service, then Kubernetes, then Terraform; never large or vendored ones', () => {
    const picked = chooseFiles([
      { path: 'node_modules/x/package.json', size: 10 },
      { path: 'services/a/package.json', size: 10 },
      { path: 'package.json', size: 10 },
      { path: 'huge/package.json', size: 5_000_000 },
      { path: 'src/index.ts', size: 10 },
      { path: 'infra/main.tf', size: 10 },
      { path: 'docker-compose.yml', size: 10 },
      { path: 'kubernetes-manifests/frontend.yaml', size: 10 },
      { path: 'kubernetes-manifests/big.yaml', size: 900_000 },
    ]);
    expect(picked).toEqual(['docker-compose.yml', 'package.json', 'services/a/package.json', 'kubernetes-manifests/frontend.yaml', 'infra/main.tf']);
  });
});

describe('reading how a system is wired from its files', () => {
  it('reads Compose services with their depends_on, links and environment', () => {
    const [db, , orders, payments, web] = parseCompose(COMPOSE);
    expect(db).toMatchObject({ name: 'db', image: 'postgres:16' });
    expect(orders).toMatchObject({ name: 'orders', build: true, dependsOn: ['db', 'cache'] });
    expect(payments!.environment).toEqual({ ORDERS_URL: 'http://orders:3000', DATABASE_URL: 'postgres://pay@db/pay' });
    expect(web!.dependsOn).toEqual(['payments']); // the map form, with a nested condition
    expect(composeServices('services:\n  api:\n    build: .\nvolumes:\n  x:\n')).toEqual([{ name: 'api', image: null, build: true }]);
  });

  it('reads Kubernetes workloads, their environment and their Services', () => {
    const r = parseK8s([
      {
        path: 'k8s/a.yaml',
        text: `apiVersion: apps/v1
kind: Deployment
metadata:
  name: frontend
  labels:
    app: frontend
spec:
  template:
    spec:
      containers:
        - name: server
          image: gcr.io/x/frontend:v1
          env:
            - name: CART_ADDR
              value: "cartservice:7070"
---
apiVersion: v1
kind: Service
metadata:
  name: cartservice
spec:
  selector:
    app: cartservice
`,
      },
    ]);
    expect(r.workloads).toEqual([{ path: 'k8s/a.yaml', kind: 'Deployment', name: 'frontend', images: ['gcr.io/x/frontend:v1'], env: [{ key: 'CART_ADDR', value: 'cartservice:7070' }] }]);
    expect(r.services.get('cartservice')).toBe('cartservice');
  });

  it('finds the host an address points at', () => {
    expect(hostsIn('http://payments:8080/x')).toContain('payments');
    expect(hostsIn('redis-cart:6379')).toContain('redis-cart');
    expect(hostsIn('postgres://user@db/app')).toContain('db');
  });
});

describe('detecting the system in a repository', () => {
  it('finds the components the files name', () => {
    const names = detectSystem(shop()).components.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['PostgreSQL Database', 'Redis Cache', 'Orders Service', 'Payments Service', 'Stripe', 'Kafka']));
  });

  it('draws only connections a file shows, and says which file', () => {
    const d = detectSystem(shop());
    const name = new Map(d.components.map((c) => [c.key, c.name]));
    const seen = d.edges.map((e) => `${name.get(e.from)} -> ${name.get(e.to)}`);
    expect(seen).toEqual(
      expect.arrayContaining([
        'Orders Service -> PostgreSQL Database', // depends_on
        'Orders Service -> Redis Cache', // depends_on
        'Payments Service -> Orders Service', // ORDERS_URL points at orders
        'Payments Service -> PostgreSQL Database', // DATABASE_URL points at db
        'Orders Service -> Kafka', // the orders service's own manifest
        'Payments Service -> Stripe', // the payments service's own manifest
      ]),
    );
    expect(d.edges.every((e) => e.evidence.length > 10)).toBe(true);
    expect(d.edges.find((e) => e.evidence.includes('ORDERS_URL'))?.evidence).toContain('docker-compose.yml');
    expect(d.edges.find((e) => e.evidence.includes('kafkajs'))?.evidence).toContain('services/orders/package.json');
  });

  it('never invents a component or a connection from what the parts are', () => {
    const d = detectSystem(shop());
    expect(d.components.some((c) => c.evidence === 'assumed' || /gateway/i.test(c.name))).toBe(false);
    // The root manifest lists tooling for the whole monorepo: the mongoose in it is not a component, and no service is said to use it.
    expect(d.components.some((c) => /mongo/i.test(c.name))).toBe(false);
  });

  it('a store only a root manifest names is shown but not connected when several services could use it', () => {
    const snap: RepoSnapshot = { ...shop(), files: { ...shop().files, 'package.json': '{"dependencies":{"mongoose":"8"}}' } };
    const d = detectSystem(snap);
    expect(d.components.some((c) => /mongo/i.test(c.name))).toBe(true);
    expect(d.edges.some((e) => e.to === 'mongo')).toBe(false);
    expect(d.unconnected).toContain('MongoDB Database');
  });

  it('a repository with one service is that service: the root manifest is its own', () => {
    const snap: RepoSnapshot = { ...shop(), paths: ['package.json'], files: { 'package.json': '{"dependencies":{"express":"4","pg":"8","stripe":"14"}}' } };
    const d = detectSystem(snap);
    const name = new Map(d.components.map((c) => [c.key, c.name]));
    expect(d.edges.map((e) => `${name.get(e.from)} -> ${name.get(e.to)}`).sort()).toEqual(['API Service -> PostgreSQL Database', 'API Service -> Stripe']);
  });

  it('reads who calls whom from Kubernetes manifests', () => {
    const k8s = (name: string, env: string, image = `gcr.io/x/${name}:1`) => `kind: Deployment\nmetadata:\n  name: ${name}\nspec:\n  template:\n    spec:\n      containers:\n        - name: s\n          image: ${image}\n          env:\n${env}`;
    const snap: RepoSnapshot = {
      ...shop(),
      paths: ['kubernetes-manifests/frontend.yaml', 'kubernetes-manifests/cart.yaml', 'kubernetes-manifests/redis.yaml'],
      files: {
        'kubernetes-manifests/frontend.yaml': k8s('frontend', '            - name: CART_ADDR\n              value: "cartservice:7070"\n'),
        'kubernetes-manifests/cart.yaml': k8s('cartservice', '            - name: REDIS_ADDR\n              value: "redis-cart:6379"\n'),
        'kubernetes-manifests/redis.yaml': k8s('redis-cart', '', 'redis:alpine'),
      },
    };
    const d = detectSystem(snap);
    const name = new Map(d.components.map((c) => [c.key, c.name]));
    expect(d.edges.map((e) => `${name.get(e.from)} -> ${name.get(e.to)}`).sort()).toEqual(['Cart Service -> Redis Cache', 'Frontend Service -> Cart Service']);
    expect(d.edges.every((e) => e.evidence.startsWith('kubernetes-manifests/'))).toBe(true);
  });

  it('a repository with nothing recognisable gives nothing', () => {
    expect(planFromRepo(empty(), { ...shop(), paths: ['README.md'], files: { 'README.md': '# hi' } })).toBeNull();
  });
});

describe('the plan from a repository', () => {
  it('draws every connection as read from the code, with its evidence, and none as a guess', () => {
    const plan = planFromRepo(empty(), shop())!;
    expect(plan.question).toMatch(/I read acme\/shop/);
    expect(plan.question).toMatch(/only those the files show/);
    expect(plan.question).toMatch(/I did not read the source code/);
    const connects = plan.steps.filter((s) => s.type === 'CONNECT');
    expect(connects.length).toBeGreaterThan(4);
    expect(connects.every((s) => s.basis === 'CODE' && !!s.evidence)).toBe(true);
    const done = executePlan(empty(), plan.steps, buildAliases(empty()), () => randomUUID());
    if (!done.ok) throw new Error(JSON.stringify(done));
    for (const e of done.doc.graph.edges) {
      expect(edgeBasisOf(e.metadata)).toBe('CODE');
      expect(edgeEvidenceOf(e.metadata)).toBeTruthy();
    }
    // each component says where it was found
    expect(done.doc.graph.nodes.every((n) => typeof n.metadata['description'] === 'string')).toBe(true);
  });

  it('says what it left unconnected, and why, instead of guessing', () => {
    const snap: RepoSnapshot = { ...shop(), files: { ...shop().files, 'package.json': '{"dependencies":{"mongoose":"8"}}' } };
    expect(planFromRepo(empty(), snap)!.question).toMatch(/Not connected, because no file shows what they connect to: .*MongoDB Database/);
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
