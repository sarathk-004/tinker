import { archTypeOf, judgeConnection, type ArchType, type GraphNode } from '@tinker/shared';
import type { DiagramDoc } from '../../diagrams/domain/index.ts';

/**
 * Wiring knowledge: how the components of a typical system are connected. Every component has a precise TYPE (see `shared/src/architecture.ts`:
 * a CDN, DNS, a firewall, a load balancer and an API gateway are different things), and a connection is only ever proposed when the architecture
 * model calls it normal. The result is a request path in the order a request really travels (client, DNS, CDN, firewall, API gateway, load
 * balancer, services), then services using caches, databases, storage and queues, queues feeding workers, and services reporting to monitoring.
 * Pure and deterministic; it needs no model, key or training data.
 */
export type Role = ArchType;

export interface ProposedEdge {
  source: string;
  target: string;
  relationship: string;
}

export interface WiringResult {
  edges: ProposedEdge[];
  /** Components that still have no connection at all (the rules could not tell where they belong). */
  unplaced: string[];
  /** Where the rules had to guess between equally good options (names did not say), so the person can check. */
  guessed: string[];
  /** Things worth saying (a connection that is only the best available, a layer that is missing). */
  notes: string[];
}

const MAX_NEW_EDGES = 40;

const iconOf = (n: GraphNode) => (typeof n.metadata['icon'] === 'string' ? (n.metadata['icon'] as string) : null);
const has = (s: string, re: RegExp) => re.test(s);
const text = (n: GraphNode) => `${n.name} ${n.technology ?? ''} ${iconOf(n) ?? ''}`.toLowerCase();

/** What part a component plays. */
export const roleOf = (n: GraphNode): Role => archTypeOf({ name: n.name, kind: n.kind, technology: n.technology, icon: iconOf(n) });

const GENERIC = new Set(['service', 'services', 'db', 'database', 'cache', 'store', 'the', 'api', 'main', 'primary', 'queue', 'worker', 'amazon', 'aws', 'app', 'server']);
const words = (n: GraphNode) => new Set(n.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !GENERIC.has(w)));
const shares = (a: GraphNode, b: GraphNode) => {
  const wb = words(b);
  return [...words(a)].some((w) => wb.has(w));
};

/** Things that go together by what they are for, even when the names share no word: a payment provider and the billing service, an email provider and notifications. */
const PURPOSE: ReadonlyArray<readonly [RegExp, readonly RegExp[]]> = [
  [/stripe|paypal|braintree|adyen|razorpay|payment|\bpay\b/, [/bill|invoice|subscription/, /pay|checkout/, /order/]],
  [/twilio|sendgrid|mailgun|\bses\b|email|\bsms\b|push|notification/, [/notif|alert|message/, /email|mail/, /worker/]],
  [/search|algolia|opensearch|elastic/, [/search/, /catalog|product|discover/]],
  [/upload|media|image|asset|\bs3\b|bucket/, [/media|upload|image|asset/, /file|content|product/]],
  [/user|account|profile|identity/, [/user|account|profile|member|customer/]],
];

function dataLabel(n: GraphNode): string {
  switch (roleOf(n)) {
    case 'sql':
      return 'SQL';
    case 'search':
      return 'search';
    case 'warehouse':
      return 'loads data';
    default:
      return 'reads and writes';
  }
}

/** The label for a hop along the request path. */
function hopLabel(from: Role, to: Role): string {
  if (from === 'client') return 'HTTPS';
  if (from === 'dns') return 'resolves to';
  if (from === 'cdn') return to === 'objectstore' ? 'origin for static files' : 'fetches from origin';
  if (from === 'waf') return 'passes filtered requests';
  if (from === 'apigateway') return to === 'loadbalancer' ? 'private integration' : 'routes requests';
  return 'routes requests';
}

export function suggestWiring(doc: DiagramDoc): WiringResult {
  const nodes = doc.graph.nodes;
  const role = new Map(nodes.map((n) => [n.id, roleOf(n)]));
  const of = (...types: Role[]) => nodes.filter((n) => types.includes(role.get(n.id)!));

  const clients = of('client');
  const dns = of('dns');
  const cdn = of('cdn');
  const waf = of('waf');
  const gateways = of('apigateway');
  const balancers = of('loadbalancer');
  const auths = of('auth');
  const apps = of('service', 'function');
  const workers = of('worker');
  const caches = of('cache');
  const data = of('sql', 'nosql', 'search', 'warehouse');
  const storages = of('objectstore');
  const messaging = of('queue', 'topic', 'stream');
  const externals = of('external');
  const monitors = of('monitor');
  const secrets = of('secrets');
  const backups = of('backup');
  const doers = apps.length > 0 ? apps : workers; // what the front door leads to

  const linked = new Set<string>();
  const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const touched = new Set<string>();
  for (const e of doc.graph.edges) {
    linked.add(key(e.sourceNodeId, e.targetNodeId));
    touched.add(e.sourceNodeId);
    touched.add(e.targetNodeId);
  }

  const out: ProposedEdge[] = [];
  const guessed: string[] = [];
  const notes: string[] = [];
  /** Add a connection, but only a normal one (or, when told, the best unusual one available). Returns whether it was added. */
  const link = (a: GraphNode, b: GraphNode, relationship: string, allowUnusual = false): boolean => {
    if (a.id === b.id || out.length >= MAX_NEW_EDGES || linked.has(key(a.id, b.id))) return false;
    const level = judgeConnection(role.get(a.id)!, role.get(b.id)!).level;
    if (level === 'wrong' || (level === 'discouraged' && !allowUnusual)) return false;
    linked.add(key(a.id, b.id));
    touched.add(a.id);
    touched.add(b.id);
    out.push({ source: a.id, target: b.id, relationship });
    return true;
  };

  /** The components a thing belongs with: those sharing a word in the name, else by purpose, else (with a note) the one its position suggests. */
  const owners = (target: GraphNode, pool: GraphNode[], index: number): GraphNode[] => {
    if (pool.length <= 1) return pool;
    const named = pool.filter((s) => shares(s, target));
    if (named.length > 0) return named;
    const t = text(target);
    for (const [what, wants] of PURPOSE) {
      if (!has(t, what)) continue;
      for (const want of wants) {
        const fits = pool.filter((s) => has(text(s), want));
        if (fits.length > 0) return fits;
      }
    }
    guessed.push(`${target.name} with ${pool[index % pool.length]!.name}`);
    return [pool[index % pool.length]!];
  };

  // 1. The request path: each layer that exists hands to the next one that exists, in the order a request travels.
  const chain: GraphNode[] = [dns[0], cdn[0], waf[0], gateways[0], balancers[0]].filter((n): n is GraphNode => !!n);
  if (chain.length > 0) {
    for (const c of clients) link(c, chain[0]!, 'HTTPS');
    for (let i = 0; i + 1 < chain.length; i++) link(chain[i]!, chain[i + 1]!, hopLabel(role.get(chain[i]!.id)!, role.get(chain[i + 1]!.id)!));
    // A second CDN, firewall, gateway or balancer of the same kind is fed from the layer before the first one.
    for (const group of [cdn, waf, gateways, balancers]) {
      const first = group[0];
      if (!first) continue;
      const before = chain[chain.findIndex((c) => c.id === first.id) - 1];
      if (before) for (const extra of group.slice(1)) link(before, extra, hopLabel(role.get(before.id)!, role.get(extra.id)!));
    }
  }

  // 2. The last layer hands requests to the services. With several of them the services are shared out.
  const door = balancers.length > 0 ? balancers : gateways;
  if (door.length === 1) for (const s of doers) link(door[0]!, s, 'routes requests');
  else door.forEach((d, i) => doers.filter((_, j) => j % door.length === i).forEach((s) => link(d, s, 'routes requests')));
  if (door.length === 0 && doers.length > 0 && clients.length > 0) {
    // No gateway or load balancer: the best available is the clients calling the first service, which is said out loud.
    const reached = clients.map((c) => link(c, doers[0]!, 'HTTPS', true)).some(Boolean);
    if (reached) notes.push(`There is no API gateway or load balancer, so the clients call ${doers[0]!.name} directly. Add one in front of the services.`);
  }

  // 3. A CDN can also front the storage that holds static files.
  for (const c of cdn.slice(0, 1)) for (const st of storages) if (/static|asset|media|site|web|public|image/i.test(st.name)) link(c, st, 'origin for static files');

  // 4. Sign-in: the API gateway authorizes requests; without one, clients sign in with the provider directly.
  for (const a of auths) {
    if (gateways[0]) link(gateways[0], a, 'authorizes requests');
    else if (clients.map((c) => link(c, a, 'signs in')).some(Boolean)) notes.push(`There is no API gateway, so the clients sign in with ${a.name} directly. With a gateway in front of the services, the gateway would authorize requests with ${a.name}.`);
  }

  // 5. Services use the data stores: one store serves them all; several are matched by name, then purpose, then shared out (and said so).
  data.forEach((db, i) => {
    const users = data.length === 1 ? doers : owners(db, doers, i);
    for (const s of users) link(s, db, dataLabel(db));
  });

  // 6. A cache sits beside the services that use a data store (cache-aside).
  const dbUsers = doers.filter((s) => data.some((db) => linked.has(key(s.id, db.id))));
  caches.forEach((c, i) => {
    const pool = dbUsers.length > 0 ? dbUsers : doers;
    for (const s of caches.length === 1 ? pool : owners(c, pool, i)) link(s, c, 'caches reads');
  });

  // 7. Object storage: used by one service, or by those named alike; every service when there are only a few.
  storages.forEach((st, i) => {
    for (const s of doers.length <= 3 ? doers : owners(st, doers, i)) link(s, st, 'stores files');
  });

  // 8. Messaging: services publish, workers consume (without workers, the last service consumes what the others publish).
  messaging.forEach((q, i) => {
    const consumers = workers.length > 0 ? workers : doers.length >= 2 ? [doers[doers.length - 1]!] : [];
    const producers = doers.filter((s) => !consumers.includes(s));
    for (const p of messaging.length === 1 ? producers : owners(q, producers.length > 0 ? producers : doers, i)) link(p, q, 'publishes events');
    for (const c of consumers) link(q, c, 'delivers events');
  });

  // 9. Workers write their results to the data store when nothing else gives them a place.
  for (const w of workers) if (doers !== workers && !touched.has(w.id) && data[0]) link(w, data[0], dataLabel(data[0]));

  // 10. Third-party services are called by the service that talks to them.
  externals.forEach((x, i) => {
    for (const s of (doers.length <= 1 ? doers : owners(x, doers, i)).slice(0, 1)) link(s, x, 'calls the API');
  });

  // 11. Monitoring watches the services (at most six, to keep the picture readable); secrets are read by the services; backups copy the data stores.
  for (const m of monitors) for (const s of doers.slice(0, 6)) link(s, m, 'sends metrics and logs');
  for (const sec of secrets) for (const s of doers.slice(0, 6)) link(s, sec, 'reads secrets');
  for (const b of backups) for (const st of [...data, ...storages].slice(0, 4)) link(st, b, 'is backed up to');

  const unplaced = nodes.filter((n) => !touched.has(n.id)).map((n) => n.name);
  return { edges: out, unplaced, guessed: [...new Set(guessed)], notes };
}

/** Where one component belongs: the connections of the whole layout that involve it (so the answer is always consistent with "connect everything"). */
export function suggestWiringFor(doc: DiagramDoc, nodeId: string): WiringResult {
  const all = suggestWiring(doc);
  const mine = all.edges.filter((e) => e.source === nodeId || e.target === nodeId);
  const name = doc.graph.nodes.find((n) => n.id === nodeId)?.name;
  return { ...all, edges: mine, unplaced: all.unplaced.filter((n) => n === name), guessed: all.guessed.filter((g) => name !== undefined && g.startsWith(name)) };
}

/** One sentence about the pattern that was used, for the reply. */
export const WIRING_EXPLANATION =
  'I followed the way a request really travels: client, then DNS, CDN, firewall, API gateway or load balancer, then the services; services use the cache, database, storage and queues; queues feed workers; services report to monitoring. I only drew connections that are normal for those components.';
