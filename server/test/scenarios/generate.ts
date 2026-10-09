import { archTypeOf, judgeConnection, type ArchType, type Requirement } from '@tinker/shared';
import type { DiagramDoc } from '../../src/modules/diagrams/domain/index.ts';
import { suggestWiring } from '../../src/modules/ai/domain/wiring.ts';

/**
 * Scenario generator: random but realistic diagrams, built from the component types tinker knows and wired by the connection rules,
 * then damaged in the ways real diagrams are damaged (a wrong arrow, a missing link, a worker drawn as a queue, a loop, an odd name).
 * Seeded, so every failure can be reproduced from its seed.
 */
export interface Variant {
  name: string;
  kind: string;
  technology: string | null;
  /** What this component is, by the architecture model. The catalogue test holds the classifier to it. */
  expect: ArchType;
}

const v = (expect: ArchType, name: string, kind: string, technology: string | null = null): Variant => ({ expect, name, kind, technology });

export const CATALOGUE: Variant[] = [
  v('client', 'Web Client', 'CLIENT'), v('client', 'Mobile App', 'CLIENT'), v('client', 'Partner Integration', 'CLIENT'),
  v('dns', 'Route 53 DNS', 'GATEWAY', 'Amazon Route 53'),
  v('cdn', 'CloudFront CDN', 'GATEWAY', 'Amazon CloudFront'), v('cdn', 'Cloudflare', 'GATEWAY', 'Cloudflare CDN'),
  v('waf', 'AWS WAF', 'GATEWAY', 'AWS WAF'), v('waf', 'Web Firewall', 'GATEWAY'),
  v('apigateway', 'API Gateway', 'GATEWAY', 'Amazon API Gateway'), v('apigateway', 'Kong Gateway', 'GATEWAY', 'Kong'),
  v('loadbalancer', 'Network Load Balancer', 'GATEWAY', 'Elastic Load Balancing'), v('loadbalancer', 'Application Load Balancer', 'GATEWAY', 'Elastic Load Balancing'), v('loadbalancer', 'Nginx', 'GATEWAY', 'Nginx load balancer'),
  v('auth', 'AWS Cognito', 'SERVICE', 'AWS Cognito (Auth)'), v('auth', 'Auth0', 'SERVICE', 'Auth0'), v('auth', 'Keycloak', 'SERVICE', 'Keycloak'),
  v('service', 'Payment Service', 'SERVICE'), v('service', 'Order Service', 'SERVICE'), v('service', 'User Service', 'SERVICE'), v('service', 'Catalog Service', 'SERVICE'),
  v('service', 'Notification Service', 'SERVICE'), v('service', 'Inventory Service', 'SERVICE'), v('service', 'Search Service', 'SERVICE'), v('service', 'Streaming Service', 'SERVICE'),
  v('function', 'Image Resizer', 'SERVICE', 'AWS Lambda'), v('function', 'Lambda Function', 'SERVICE', 'AWS Lambda'),
  v('worker', 'Payment Worker', 'SERVICE', 'Worker'), v('worker', 'Queue Worker', 'QUEUE', 'Worker Service'), v('worker', 'Email Consumer', 'SERVICE', 'Worker'),
  v('workflow', 'Step Functions', 'SERVICE', 'AWS Step Functions'),
  v('cache', 'Redis Cache', 'CACHE', 'Redis'), v('cache', 'Memcached', 'CACHE', 'Memcached'),
  v('sql', 'PostgreSQL', 'DATABASE', 'PostgreSQL'), v('sql', 'Orders Database', 'DATABASE', 'MySQL'), v('sql', 'Aurora', 'DATABASE', 'Amazon Aurora'),
  v('nosql', 'DynamoDB', 'DATABASE', 'DynamoDB'), v('nosql', 'MongoDB', 'DATABASE', 'MongoDB'),
  v('search', 'OpenSearch', 'DATABASE', 'OpenSearch'),
  v('warehouse', 'Redshift', 'DATABASE', 'Amazon Redshift'),
  v('objectstore', 'S3 Bucket', 'STORAGE', 'Amazon S3'), v('objectstore', 'Media Storage', 'STORAGE', 'Amazon S3'),
  v('queue', 'Amazon SQS', 'QUEUE', 'Amazon SQS'), v('queue', 'Payment Queue', 'QUEUE', 'Amazon SQS'), v('queue', 'RabbitMQ', 'QUEUE', 'RabbitMQ'),
  v('topic', 'SNS Topic', 'QUEUE', 'Amazon SNS'),
  v('stream', 'Kinesis Stream', 'QUEUE', 'Amazon Kinesis'), v('stream', 'Kafka', 'QUEUE', 'Kafka'),
  v('external', 'Stripe', 'EXTERNAL', 'Stripe'), v('external', 'Twilio', 'EXTERNAL', 'Twilio'), v('external', 'SendGrid', 'EXTERNAL', 'SendGrid'),
  v('monitor', 'CloudWatch', 'SERVICE', 'Amazon CloudWatch'), v('monitor', 'Datadog', 'SERVICE', 'Datadog'),
  v('secrets', 'Secrets Manager', 'SERVICE', 'AWS Secrets Manager'),
  v('backup', 'AWS Backup', 'SERVICE', 'AWS Backup'),
];

export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
    chance: (p: number) => next() < p,
  };
}
export type Rng = ReturnType<typeof rng>;

const uuid = (prefix: string, n: number) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type Node = { id: string; name: string; kind: string; technology: string | null; description: null; group: null; metadata: Record<string, unknown> };
type Edge = { id: string; sourceNodeId: string; targetNodeId: string; relationship: string | null; protocol: null; metadata: Record<string, unknown> };

export function makeDoc(nodes: Array<Pick<Variant, 'name' | 'kind' | 'technology'>>, edges: Array<[number, number]> = []): DiagramDoc {
  const ns: Node[] = nodes.map((n, i) => ({ id: uuid('0', i), name: n.name, kind: n.kind, technology: n.technology, description: null, group: null, metadata: {} }));
  const es: Edge[] = edges.map(([a, b], i) => ({ id: uuid('1', i), sourceNodeId: ns[a]!.id, targetNodeId: ns[b]!.id, relationship: null, protocol: null, metadata: {} }));
  return { graph: { nodes: ns, edges: es }, presentation: { nodePositions: {}, viewport: { x: 0, y: 0, zoom: 1 } } } as unknown as DiagramDoc;
}

const ofType = (t: ArchType) => CATALOGUE.filter((c) => c.expect === t);

/** A plausible system: some front door, one to four services, and whatever else a system of that size would have, wired by the rules. */
export function baseDiagram(r: Rng): DiagramDoc {
  const chosen: Variant[] = [r.pick(ofType('client'))];
  const maybe = (t: ArchType, p: number, count = 1) => {
    if (!r.chance(p)) return;
    const pool = ofType(t);
    for (let i = 0; i < count; i++) {
      const c = r.pick(pool);
      if (!chosen.some((x) => x.name === c.name)) chosen.push(c);
    }
  };
  maybe('dns', 0.3);
  maybe('cdn', 0.4);
  maybe('waf', 0.2);
  maybe('apigateway', 0.6);
  maybe('loadbalancer', 0.4);
  maybe('auth', 0.4);
  const services = ofType('service').slice();
  for (let i = 0; i < 1 + r.int(4); i++) {
    const s = services.splice(r.int(services.length), 1)[0];
    if (s) chosen.push(s);
  }
  maybe('function', 0.15);
  maybe('worker', 0.3);
  maybe('cache', 0.5);
  maybe('sql', 0.6);
  maybe('nosql', 0.3);
  maybe('objectstore', 0.3);
  maybe('queue', 0.35);
  maybe('topic', 0.1);
  maybe('external', 0.3);
  maybe('monitor', 0.3);
  const doc = makeDoc(chosen);
  const wiring = suggestWiring(doc);
  const index = new Map(doc.graph.nodes.map((n, i) => [n.id, i]));
  return makeDoc(chosen, wiring.edges.map((e) => [index.get(e.source)!, index.get(e.target)!] as [number, number]));
}

type Mutation = { label: string; apply: (doc: DiagramDoc, r: Rng) => DiagramDoc | null };

const typeOf = (n: Node) => archTypeOf({ name: n.name, kind: n.kind, technology: n.technology, icon: null });
const rebuild = (doc: DiagramDoc, nodes: Node[], edges: Edge[]) => ({ graph: { nodes, edges }, presentation: doc.presentation }) as unknown as DiagramDoc;
const parts = (doc: DiagramDoc) => ({ nodes: doc.graph.nodes as unknown as Node[], edges: doc.graph.edges as unknown as Edge[] });
const nextEdgeId = (edges: Edge[], bump = 0) => uuid('1', 1000 + Math.max(0, ...edges.map((e) => Number(e.id.slice(-12)) - 1000 + 1)) + bump);

export const MUTATIONS: Mutation[] = [
  {
    label: 'drop a connection',
    apply: (d, r) => {
      const { nodes, edges } = parts(d);
      if (edges.length === 0) return null;
      const drop = r.int(edges.length);
      return rebuild(d, nodes, edges.filter((_, i) => i !== drop));
    },
  },
  {
    label: 'add a wrong connection',
    apply: (d, r) => {
      const { nodes, edges } = parts(d);
      for (let tries = 0; tries < 40; tries++) {
        const a = r.pick(nodes);
        const b = r.pick(nodes);
        if (a.id === b.id || edges.some((e) => e.sourceNodeId === a.id && e.targetNodeId === b.id)) continue;
        if (judgeConnection(typeOf(a), typeOf(b)).level !== 'wrong') continue;
        return rebuild(d, nodes, [...edges, { id: nextEdgeId(edges), sourceNodeId: a.id, targetNodeId: b.id, relationship: null, protocol: null, metadata: {} }]);
      }
      return null;
    },
  },
  {
    label: 'add an unusual connection',
    apply: (d, r) => {
      const { nodes, edges } = parts(d);
      for (let tries = 0; tries < 40; tries++) {
        const a = r.pick(nodes);
        const b = r.pick(nodes);
        if (a.id === b.id || edges.some((e) => e.sourceNodeId === a.id && e.targetNodeId === b.id)) continue;
        if (judgeConnection(typeOf(a), typeOf(b)).level !== 'discouraged') continue;
        return rebuild(d, nodes, [...edges, { id: nextEdgeId(edges), sourceNodeId: a.id, targetNodeId: b.id, relationship: null, protocol: null, metadata: {} }]);
      }
      return null;
    },
  },
  {
    label: 'remove a component',
    apply: (d, r) => {
      const { nodes, edges } = parts(d);
      if (nodes.length < 3) return null;
      const gone = r.pick(nodes).id;
      return rebuild(d, nodes.filter((n) => n.id !== gone), edges.filter((e) => e.sourceNodeId !== gone && e.targetNodeId !== gone));
    },
  },
  {
    label: 'add a loose component',
    apply: (d, r) => {
      const { nodes, edges } = parts(d);
      const c = r.pick(CATALOGUE);
      return rebuild(d, [...nodes, { id: uuid('0', 300 + nodes.length), name: `${c.name} ${nodes.length}`, kind: c.kind, technology: c.technology, description: null, group: null, metadata: {} }], edges);
    },
  },
  {
    label: 'draw a worker with the queue shape',
    apply: (d, r) => {
      const { nodes, edges } = parts(d);
      const workers = nodes.filter((n) => typeOf(n) === 'worker');
      if (workers.length === 0) return null;
      const w = r.pick(workers);
      return rebuild(d, nodes.map((n) => (n.id === w.id ? { ...n, kind: 'QUEUE', technology: n.technology ?? 'Worker' } : n)), edges);
    },
  },
  {
    label: 'add a call back (a loop)',
    apply: (d) => {
      const { nodes, edges } = parts(d);
      const services = nodes.filter((n) => typeOf(n) === 'service');
      for (const e of edges) {
        const a = nodes.find((n) => n.id === e.sourceNodeId)!;
        const b = nodes.find((n) => n.id === e.targetNodeId)!;
        if (typeOf(a) === 'service' && typeOf(b) === 'service' && !edges.some((x) => x.sourceNodeId === b.id && x.targetNodeId === a.id)) {
          return rebuild(d, nodes, [...edges, { id: nextEdgeId(edges), sourceNodeId: b.id, targetNodeId: a.id, relationship: null, protocol: null, metadata: {} }]);
        }
      }
      if (services.length >= 2) {
        const [a, b] = [services[0]!, services[1]!];
        if (edges.some((e) => (e.sourceNodeId === a.id && e.targetNodeId === b.id) || (e.sourceNodeId === b.id && e.targetNodeId === a.id))) return null;
        return rebuild(d, nodes, [...edges, { id: nextEdgeId(edges), sourceNodeId: a.id, targetNodeId: b.id, relationship: null, protocol: null, metadata: {} }, { id: nextEdgeId(edges, 1), sourceNodeId: b.id, targetNodeId: a.id, relationship: null, protocol: null, metadata: {} }]);
      }
      return null;
    },
  },
  {
    label: 'a client reaches a service directly',
    apply: (d) => {
      const { nodes, edges } = parts(d);
      const client = nodes.find((n) => typeOf(n) === 'client');
      const service = nodes.find((n) => typeOf(n) === 'service');
      if (!client || !service || edges.some((e) => e.sourceNodeId === client.id && e.targetNodeId === service.id)) return null;
      return rebuild(d, nodes, [...edges, { id: nextEdgeId(edges), sourceNodeId: client.id, targetNodeId: service.id, relationship: null, protocol: null, metadata: {} }]);
    },
  },
  {
    label: 'a client reaches a database directly',
    apply: (d) => {
      const { nodes, edges } = parts(d);
      const client = nodes.find((n) => typeOf(n) === 'client');
      const db = nodes.find((n) => ['sql', 'nosql'].includes(typeOf(n)));
      if (!client || !db || edges.some((e) => e.sourceNodeId === client.id && e.targetNodeId === db.id)) return null;
      return rebuild(d, nodes, [...edges, { id: nextEdgeId(edges), sourceNodeId: client.id, targetNodeId: db.id, relationship: null, protocol: null, metadata: {} }]);
    },
  },
  {
    label: 'two services share one more store',
    apply: (d, r) => {
      const { nodes, edges } = parts(d);
      const db = nodes.find((n) => ['sql', 'nosql'].includes(typeOf(n)));
      if (!db) return null;
      const services = nodes.filter((n) => typeOf(n) === 'service' && !edges.some((e) => e.sourceNodeId === n.id && e.targetNodeId === db.id));
      if (services.length === 0) return null;
      return rebuild(d, nodes, [...edges, { id: nextEdgeId(edges), sourceNodeId: r.pick(services).id, targetNodeId: db.id, relationship: null, protocol: null, metadata: {} }]);
    },
  },
  {
    label: 'a long chain of services',
    apply: (d) => {
      const { nodes, edges } = parts(d);
      const head = nodes.find((n) => typeOf(n) === 'service');
      if (!head) return null;
      const hops = ['Hop A', 'Hop B', 'Hop C', 'Hop D'].map((name, i) => ({ id: uuid('0', 400 + nodes.length + i), name: `${name} Service`, kind: 'SERVICE', technology: null, description: null, group: null, metadata: {} }) as Node);
      const chain = [head, ...hops];
      const added = chain.slice(1).map((n, i) => ({ id: nextEdgeId(edges, i), sourceNodeId: chain[i]!.id, targetNodeId: n.id, relationship: null, protocol: null, metadata: {} }) as Edge);
      return rebuild(d, [...nodes, ...hops], [...edges, ...added]);
    },
  },
  {
    label: 'a service calls several others itself',
    apply: (d) => {
      const { nodes, edges } = parts(d);
      const hub = nodes.find((n) => typeOf(n) === 'service');
      if (!hub) return null;
      const others = ['Fan A', 'Fan B', 'Fan C'].map((name, i) => ({ id: uuid('0', 450 + nodes.length + i), name: `${name} Service`, kind: 'SERVICE', technology: null, description: null, group: null, metadata: {} }) as Node);
      const added = others.map((n, i) => ({ id: nextEdgeId(edges, i), sourceNodeId: hub.id, targetNodeId: n.id, relationship: null, protocol: null, metadata: {} }) as Edge);
      return rebuild(d, [...nodes, ...others], [...edges, ...added]);
    },
  },
];

export interface Scenario {
  seed: number;
  doc: DiagramDoc;
  history: string[];
}

export function scenario(seed: number): Scenario {
  const r = rng(seed);
  let doc = baseDiagram(r);
  const history: string[] = [];
  const damage = r.int(4); // 0 to 3 kinds of damage
  for (let i = 0; i < damage; i++) {
    const m = r.pick(MUTATIONS);
    const next = m.apply(doc, r);
    if (next) {
      doc = next;
      history.push(m.label);
    }
  }
  return { seed, doc, history };
}

/** What people actually write as requirements: functional (what it does) and non-functional (how well), with and without a target. */
const REQUIREMENT_TEMPLATES: ReadonlyArray<Pick<Requirement, 'kind' | 'category' | 'title' | 'target' | 'priority'>> = [
  { kind: 'FUNCTIONAL', category: null, title: 'Customers can pay for their orders', target: null, priority: 'MUST' },
  { kind: 'FUNCTIONAL', category: null, title: 'Users can search the catalogue', target: null, priority: 'SHOULD' },
  { kind: 'FUNCTIONAL', category: null, title: 'Send email and SMS notifications', target: null, priority: 'SHOULD' },
  { kind: 'FUNCTIONAL', category: null, title: 'Users can upload product photos', target: null, priority: 'COULD' },
  { kind: 'FUNCTIONAL', category: null, title: 'Users sign in with their email', target: null, priority: 'MUST' },
  { kind: 'FUNCTIONAL', category: null, title: 'Live order updates in real time', target: null, priority: 'COULD' },
  { kind: 'FUNCTIONAL', category: null, title: 'Weekly sales reports for managers', target: null, priority: 'SHOULD' },
  { kind: 'FUNCTIONAL', category: null, title: 'Run nightly batch jobs', target: null, priority: 'SHOULD' },
  { kind: 'FUNCTIONAL', category: null, title: 'Recommend products to each user', target: null, priority: 'COULD' },
  { kind: 'NON_FUNCTIONAL', category: 'AVAILABILITY', title: 'The shop stays up', target: '99.9%', priority: 'MUST' },
  { kind: 'NON_FUNCTIONAL', category: 'PERFORMANCE', title: 'Pages load fast', target: 'under 200 ms', priority: 'SHOULD' },
  { kind: 'NON_FUNCTIONAL', category: 'SCALABILITY', title: 'Handle sale-day traffic', target: '10k requests per second', priority: 'SHOULD' },
  { kind: 'NON_FUNCTIONAL', category: 'SECURITY', title: 'Only signed-in users reach the data', target: null, priority: 'MUST' },
  { kind: 'NON_FUNCTIONAL', category: 'DURABILITY', title: 'No order is ever lost', target: null, priority: 'MUST' },
  { kind: 'NON_FUNCTIONAL', category: 'CONSISTENCY', title: 'Stock counts are always right', target: null, priority: 'SHOULD' },
  { kind: 'NON_FUNCTIONAL', category: 'OBSERVABILITY', title: 'We are alerted when something fails', target: null, priority: 'SHOULD' },
  { kind: 'NON_FUNCTIONAL', category: 'COMPLIANCE', title: 'Keep an audit trail of changes', target: null, priority: 'MUST' },
  { kind: 'NON_FUNCTIONAL', category: 'COST', title: 'Keep running costs low', target: null, priority: 'COULD' },
  { kind: 'NON_FUNCTIONAL', category: 'OTHER', title: 'Easy to deploy', target: null, priority: 'COULD' },
];

/** One to four requirements chosen at random (each at most once), valid as stored requirements. */
export function requirementsFor(seed: number): Requirement[] {
  const r = rng(seed * 7919 + 13);
  const pool = REQUIREMENT_TEMPLATES.slice();
  const out: Requirement[] = [];
  for (let i = 0; i < 1 + r.int(4); i++) {
    const t = pool.splice(r.int(pool.length), 1)[0]!;
    out.push({ id: uuid('2', i), ...t, detail: null, nodeIds: [], edgeIds: [], createdAt: '2026-10-09T00:00:00.000Z', updatedAt: '2026-10-09T00:00:00.000Z' });
  }
  return out;
}
