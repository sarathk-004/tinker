import { archTypeOf, judgeConnection, type ArchType, type NodeKind } from '@tinker/shared';
import type { DiagramDoc } from '../../diagrams/domain/index.ts';
import { buildAliases, markGuess, type PlanStep } from './plan.ts';
import { typeOfNode } from './system-model.ts';

/**
 * Blueprints: the usual designs of well-known systems (a tweet feed, payments, chat...), written once as parts and connections. Asked to
 * build one from scratch, tinker proposes all of it; asked to build one on top of an existing diagram, it reuses what is already there
 * (the API gateway, sign-in, database, monitoring...) and adds only what is missing. Every connection in every blueprint is checked against
 * the architecture table by the tests, so a blueprint can never propose a connection the advisor would call wrong.
 */
export interface Part {
  key: string;
  name: string;
  kind: NodeKind;
  technology?: string;
  /** Shared infrastructure: when the diagram already has a component of this type, it is used instead of adding another. */
  shared?: ArchType;
}
export type Link = readonly [from: string, to: string, relationship: string];
export interface Blueprint {
  id: string;
  title: string;
  /** What the person writes to ask for it. */
  match: RegExp;
  parts: Part[];
  links: Link[];
}

const CLIENT: Part = { key: 'client', name: 'Web Client', kind: 'CLIENT', shared: 'client' };
const GATEWAY: Part = { key: 'gateway', name: 'API Gateway', kind: 'GATEWAY', technology: 'Amazon API Gateway', shared: 'apigateway' };
const AUTH: Part = { key: 'auth', name: 'AWS Cognito', kind: 'SERVICE', technology: 'AWS Cognito (Auth)', shared: 'auth' };
const MONITOR: Part = { key: 'monitor', name: 'CloudWatch', kind: 'SERVICE', technology: 'Amazon CloudWatch', shared: 'monitor' };
const CDN: Part = { key: 'cdn', name: 'CloudFront CDN', kind: 'GATEWAY', technology: 'Amazon CloudFront', shared: 'cdn' };

export const BLUEPRINTS: Blueprint[] = [
  {
    id: 'tweet-feed',
    title: 'a tweet and timeline system',
    match: /\b(?:tweets?|twitter|timelines?|news ?feed|social (?:feed|network|media)|microblog\w*|x\.com)\b/i,
    parts: [
      CLIENT,
      CDN,
      GATEWAY,
      AUTH,
      { key: 'tweets', name: 'Tweet Service', kind: 'SERVICE' },
      { key: 'timeline', name: 'Timeline Service', kind: 'SERVICE' },
      { key: 'follows', name: 'Follow Service', kind: 'SERVICE' },
      { key: 'fanout', name: 'Fan-out Worker', kind: 'SERVICE', technology: 'Worker' },
      { key: 'events', name: 'Tweet Events', kind: 'QUEUE', technology: 'Amazon SQS' },
      { key: 'tweetdb', name: 'Tweet Database', kind: 'DATABASE', technology: 'DynamoDB' },
      { key: 'graphdb', name: 'Follow Graph Database', kind: 'DATABASE', technology: 'PostgreSQL' },
      { key: 'cache', name: 'Timeline Cache', kind: 'CACHE', technology: 'Redis' },
      { key: 'media', name: 'Media Storage', kind: 'STORAGE', technology: 'Amazon S3' },
      MONITOR,
    ],
    links: [
      ['client', 'cdn', 'HTTPS'],
      ['cdn', 'gateway', 'fetches from origin'],
      ['gateway', 'auth', 'authorizes requests'],
      ['gateway', 'tweets', 'routes requests'],
      ['gateway', 'timeline', 'routes requests'],
      ['gateway', 'follows', 'routes requests'],
      ['tweets', 'tweetdb', 'reads and writes'],
      ['tweets', 'events', 'publishes events'],
      ['tweets', 'media', 'stores files'],
      ['events', 'fanout', 'delivers events'],
      ['fanout', 'cache', 'reads and writes'],
      ['follows', 'graphdb', 'SQL'],
      ['fanout', 'follows', 'looks up followers'],
      ['timeline', 'cache', 'caches reads'],
      ['timeline', 'tweetdb', 'reads and writes'],
      ['tweets', 'monitor', 'sends metrics and logs'],
      ['timeline', 'monitor', 'sends metrics and logs'],
    ],
  },
  {
    id: 'payments',
    title: 'a basic payments system',
    match: /\b(?:payments?|checkout|billing|pay(?:ing)? (?:for|with)|stripe)\b/i,
    parts: [
      CLIENT,
      GATEWAY,
      AUTH,
      { key: 'payments', name: 'Payment Service', kind: 'SERVICE' },
      { key: 'orders', name: 'Order Service', kind: 'SERVICE' },
      { key: 'ledger', name: 'Ledger Database', kind: 'DATABASE', technology: 'PostgreSQL' },
      { key: 'psp', name: 'Stripe', kind: 'EXTERNAL', technology: 'Stripe' },
      { key: 'events', name: 'Payment Events', kind: 'QUEUE', technology: 'Amazon SQS' },
      { key: 'notify', name: 'Receipt Service', kind: 'SERVICE' },
      { key: 'secrets', name: 'Secrets Manager', kind: 'SERVICE', technology: 'AWS Secrets Manager', shared: 'secrets' },
      MONITOR,
    ],
    links: [
      ['client', 'gateway', 'HTTPS'],
      ['gateway', 'auth', 'authorizes requests'],
      ['gateway', 'payments', 'routes requests'],
      ['gateway', 'orders', 'routes requests'],
      ['orders', 'payments', 'requests payment'],
      ['payments', 'ledger', 'SQL'],
      ['payments', 'psp', 'calls the API'],
      ['payments', 'events', 'publishes events'],
      ['events', 'notify', 'delivers events'],
      ['payments', 'secrets', 'reads secrets'],
      ['payments', 'monitor', 'sends metrics and logs'],
    ],
  },
  {
    id: 'chat',
    title: 'a chat system',
    match: /\b(?:chat|messag(?:ing|enger)|whatsapp|slack|direct messages?)\b/i,
    parts: [
      CLIENT,
      { key: 'lb', name: 'Network Load Balancer', kind: 'GATEWAY', technology: 'Elastic Load Balancing', shared: 'loadbalancer' },
      AUTH,
      GATEWAY,
      { key: 'chat', name: 'Chat Service', kind: 'SERVICE' },
      { key: 'presence', name: 'Presence Service', kind: 'SERVICE' },
      { key: 'bus', name: 'Message Bus', kind: 'QUEUE', technology: 'Kafka' },
      { key: 'push', name: 'Push Notification Service', kind: 'SERVICE' },
      { key: 'history', name: 'Message Database', kind: 'DATABASE', technology: 'DynamoDB' },
      { key: 'cache', name: 'Presence Cache', kind: 'CACHE', technology: 'Redis' },
      MONITOR,
    ],
    links: [
      ['client', 'gateway', 'HTTPS'],
      ['gateway', 'auth', 'authorizes requests'],
      ['gateway', 'lb', 'private integration'],
      ['lb', 'chat', 'routes requests'],
      ['lb', 'presence', 'routes requests'],
      ['chat', 'bus', 'publishes events'],
      ['bus', 'push', 'delivers events'],
      ['chat', 'history', 'reads and writes'],
      ['presence', 'cache', 'reads and writes'],
      ['chat', 'monitor', 'sends metrics and logs'],
    ],
  },
  {
    id: 'url-shortener',
    title: 'a URL shortener',
    match: /\b(?:url|link) ?shorten\w*|\bbit\.?ly\b|\btiny ?url\b/i,
    parts: [
      CLIENT,
      GATEWAY,
      { key: 'shorten', name: 'Shortener Service', kind: 'SERVICE' },
      { key: 'redirect', name: 'Redirect Service', kind: 'SERVICE' },
      { key: 'cache', name: 'Link Cache', kind: 'CACHE', technology: 'Redis' },
      { key: 'db', name: 'Link Database', kind: 'DATABASE', technology: 'DynamoDB' },
      MONITOR,
    ],
    links: [
      ['client', 'gateway', 'HTTPS'],
      ['gateway', 'shorten', 'routes requests'],
      ['gateway', 'redirect', 'routes requests'],
      ['shorten', 'db', 'reads and writes'],
      ['redirect', 'cache', 'caches reads'],
      ['redirect', 'db', 'reads and writes'],
      ['redirect', 'monitor', 'sends metrics and logs'],
    ],
  },
  {
    id: 'ecommerce',
    title: 'an online shop',
    match: /\b(?:e-?commerce|online (?:shop|store)|web ?shop|shopping cart|marketplace)\b/i,
    parts: [
      CLIENT,
      CDN,
      GATEWAY,
      AUTH,
      { key: 'catalog', name: 'Catalog Service', kind: 'SERVICE' },
      { key: 'cart', name: 'Cart Service', kind: 'SERVICE' },
      { key: 'orders', name: 'Order Service', kind: 'SERVICE' },
      { key: 'payments', name: 'Payment Service', kind: 'SERVICE' },
      { key: 'search', name: 'Product Search', kind: 'DATABASE', technology: 'OpenSearch' },
      { key: 'db', name: 'Orders Database', kind: 'DATABASE', technology: 'PostgreSQL' },
      { key: 'cache', name: 'Catalog Cache', kind: 'CACHE', technology: 'Redis' },
      { key: 'images', name: 'Product Images', kind: 'STORAGE', technology: 'Amazon S3' },
      { key: 'events', name: 'Order Events', kind: 'QUEUE', technology: 'Amazon SQS' },
      { key: 'psp', name: 'Stripe', kind: 'EXTERNAL', technology: 'Stripe' },
      MONITOR,
    ],
    links: [
      ['client', 'cdn', 'HTTPS'],
      ['cdn', 'gateway', 'fetches from origin'],
      ['cdn', 'images', 'origin for static files'],
      ['gateway', 'auth', 'authorizes requests'],
      ['gateway', 'catalog', 'routes requests'],
      ['gateway', 'cart', 'routes requests'],
      ['gateway', 'orders', 'routes requests'],
      ['catalog', 'search', 'search'],
      ['catalog', 'cache', 'caches reads'],
      ['orders', 'db', 'SQL'],
      ['orders', 'payments', 'requests payment'],
      ['payments', 'psp', 'calls the API'],
      ['orders', 'events', 'publishes events'],
      ['orders', 'monitor', 'sends metrics and logs'],
    ],
  },
  {
    id: 'video',
    title: 'a video streaming system',
    match: /\b(?:video|streaming|youtube|netflix|vod)\b/i,
    parts: [
      CLIENT,
      CDN,
      GATEWAY,
      AUTH,
      { key: 'upload', name: 'Upload Service', kind: 'SERVICE' },
      { key: 'catalog', name: 'Video Catalog Service', kind: 'SERVICE' },
      { key: 'raw', name: 'Raw Video Storage', kind: 'STORAGE', technology: 'Amazon S3' },
      { key: 'jobs', name: 'Transcode Jobs', kind: 'QUEUE', technology: 'Amazon SQS' },
      { key: 'transcoder', name: 'Transcoding Worker', kind: 'SERVICE', technology: 'Worker' },
      { key: 'encoded', name: 'Encoded Video Storage', kind: 'STORAGE', technology: 'Amazon S3' },
      { key: 'db', name: 'Video Metadata Database', kind: 'DATABASE', technology: 'PostgreSQL' },
      MONITOR,
    ],
    links: [
      ['client', 'cdn', 'HTTPS'],
      ['cdn', 'gateway', 'fetches from origin'],
      ['cdn', 'encoded', 'origin for static files'],
      ['gateway', 'auth', 'authorizes requests'],
      ['gateway', 'upload', 'routes requests'],
      ['gateway', 'catalog', 'routes requests'],
      ['upload', 'raw', 'stores files'],
      ['upload', 'jobs', 'publishes events'],
      ['jobs', 'transcoder', 'delivers events'],
      ['transcoder', 'encoded', 'stores files'],
      ['catalog', 'db', 'SQL'],
      ['transcoder', 'db', 'SQL'],
      ['upload', 'monitor', 'sends metrics and logs'],
    ],
  },
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** "Build a payments system", "design a tweet flow from scratch", "create a basic chat app on top of this": which blueprint, or null. */
export function blueprintFor(text: string): Blueprint | null {
  const asks = /^(?:please\s+|can you\s+|could you\s+)?(?:build|design|create|make|generate|draw|sketch|scaffold|set up|give me|i (?:want|need)|add|implement|develop|architect)\b/i.test(text.trim());
  const system = /\b(?:system|flow|architecture|pipeline|backend|clone|app|application|platform|design|feature|service layer|from scratch|on top of|end to end|e2e|solution|infrastructure)\b/i.test(text);
  if (!asks || !system || text.length > 240) return null;
  return BLUEPRINTS.find((b) => b.match.test(text)) ?? null;
}

export interface BlueprintPlan {
  question: string;
  steps: PlanStep[];
  added: string[];
  reused: string[];
}

/** The plan that adds a blueprint to a diagram: new components for what is missing, existing ones reused, and the connections that are not there yet. */
export function planBlueprint(doc: DiagramDoc, blueprint: Blueprint): BlueprintPlan {
  const aliases = buildAliases(doc);
  const refOf = new Map<string, string>(); // part key -> alias (existing nXX, or newYY)
  const steps: PlanStep[] = [];
  const added: string[] = [];
  const reused: string[] = [];
  const existingByName = new Map(doc.graph.nodes.map((n) => [norm(n.name), n]));
  const taken = new Set<string>(); // an existing component fills one part only
  let k = 0;

  for (const part of blueprint.parts) {
    const same = existingByName.get(norm(part.name));
    const shared = !same && part.shared ? doc.graph.nodes.find((n) => !taken.has(n.id) && typeOfNode(n) === part.shared) : undefined;
    const found = same ?? shared;
    if (found) {
      taken.add(found.id);
      refOf.set(part.key, aliases.nodeToAlias.get(found.id)!);
      reused.push(found.name);
      continue;
    }
    const as = `new${++k}`;
    refOf.set(part.key, as);
    steps.push({ type: 'ADD_NODE', as, name: part.name, kind: part.kind, ...(part.technology ? { technology: part.technology } : {}) });
    added.push(part.name);
  }

  const idOf = new Map(doc.graph.nodes.map((n) => [aliases.nodeToAlias.get(n.id)!, n.id]));
  const linked = new Set(doc.graph.edges.map((e) => `${e.sourceNodeId}|${e.targetNodeId}`));
  let connections = 0;
  for (const [from, to, relationship] of blueprint.links) {
    const a = refOf.get(from)!;
    const b = refOf.get(to)!;
    if (a === b) continue;
    const ida = idOf.get(a);
    const idb = idOf.get(b);
    if (ida && idb && (linked.has(`${ida}|${idb}`) || linked.has(`${idb}|${ida}`))) continue; // both already there and joined
    steps.push({ type: 'CONNECT', source: a, target: b, relationship });
    connections++;
  }

  const list = (xs: string[]) => (xs.length <= 3 ? xs.join(', ') : `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} more`);
  const parts: string[] = [`I would build ${blueprint.title}: add ${added.length} component${added.length === 1 ? '' : 's'} (${list(added)}) and ${connections} connection${connections === 1 ? '' : 's'}.`];
  if (reused.length > 0) parts.push(`I would reuse what you already have: ${list(reused)}.`);
  return { question: `${parts.join(' ')} Do that?`, steps: markGuess(steps), added, reused };
}

/** Used by the tests: every link of every blueprint is normal by the architecture table. */
export function badBlueprintLinks(): string[] {
  const out: string[] = [];
  for (const b of BLUEPRINTS) {
    const type = new Map(
      b.parts.map((p) => [p.key, archTypeOf({ name: p.name, kind: p.kind, technology: p.technology ?? null, icon: null })] as const),
    );
    for (const [from, to] of b.links) {
      const j = judgeConnection(type.get(from)!, type.get(to)!);
      if (j.level !== 'ok') out.push(`${b.id}: ${from} (${type.get(from)}) -> ${to} (${type.get(to)}) is ${j.level}`);
    }
  }
  return out;
}
