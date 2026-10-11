/**
 * What each component actually is, and which components may legitimately connect to which.
 *
 * "Gateway" is a drawing kind, not an architecture role: Route 53 (DNS), CloudFront (CDN), a firewall, a load balancer and an API gateway
 * are all drawn as gateways, but they sit at different places in a request's path and only some of them can be called by a service. This file
 * gives every component a precise TYPE and says, for every pair of types, whether a connection from one to the other is normal, unusual, or wrong,
 * with the reason. The advisor, the requirement fixes, the "connect logically" command and tinker's replies all use this one model, so a suggested
 * connection is never one the model itself would call wrong.
 *
 * A connection A -> B means "A sends requests or data to B".
 */
export type ArchType =
  | 'client'
  | 'dns'
  | 'cdn'
  | 'waf'
  | 'loadbalancer'
  | 'apigateway'
  | 'auth'
  | 'service'
  | 'function'
  | 'worker'
  | 'workflow'
  | 'cache'
  | 'sql'
  | 'nosql'
  | 'search'
  | 'warehouse'
  | 'objectstore'
  | 'queue'
  | 'topic'
  | 'stream'
  | 'external'
  | 'monitor'
  | 'secrets'
  | 'backup'
  | 'other';

export interface ArchNode {
  name: string;
  kind: string; // CLIENT, GATEWAY, SERVICE, DATABASE, CACHE, QUEUE, STORAGE, EXTERNAL, GENERIC
  technology?: string | null | undefined;
  /** The icon key of the catalog service, when the component has one (it is the most reliable sign of what it is). */
  icon?: string | null | undefined;
}

export const TYPE_LABEL: Record<ArchType, string> = {
  client: 'a client',
  dns: 'a DNS service',
  cdn: 'a CDN',
  waf: 'a firewall',
  loadbalancer: 'a load balancer',
  apigateway: 'an API gateway',
  auth: 'a sign-in service',
  service: 'a service',
  function: 'a function',
  worker: 'a background worker',
  workflow: 'a workflow engine',
  cache: 'a cache',
  sql: 'a relational database',
  nosql: 'a NoSQL database',
  search: 'a search index',
  warehouse: 'a data warehouse',
  objectstore: 'object storage',
  queue: 'a queue',
  topic: 'a topic',
  stream: 'a stream',
  external: 'a third-party service',
  monitor: 'a monitoring service',
  secrets: 'a secrets or key service',
  backup: 'a backup service',
  other: 'a component',
};

const rx = (s: string) => new RegExp(s, 'i');
const T = {
  dns: rx('route ?53|\\bdns\\b|domain name'),
  cdn: rx('cloudfront|\\bcdn\\b|akamai|fastly|content delivery'),
  waf: rx('\\bwaf\\b|shield|firewall'),
  apigateway: rx('api ?gateway|apigee|\\bkong\\b|appsync|graphql'),
  loadbalancer: rx('load ?balanc|\\balb\\b|\\belb\\b|\\bnlb\\b|nginx|haproxy|traefik|envoy|ingress|reverse proxy'),
  auth: rx('cognito|auth0|okta|keycloak|identity|\\bsso\\b|oauth|\\blogin\\b|sign.?in|authenticat'),
  monitor: rx('cloudwatch|x-?ray|grafana|prometheus|datadog|sentry|new.?relic|observab|splunk|tracing|logging|\\blogs?\\b|monitor'),
  secrets: rx('\\bkms\\b|secrets? manager|\\bvault\\b|parameter store|key management'),
  backup: rx('backup|snapshot'),
  workflow: rx('step functions|workflow|airflow|state machine|orchestrat'),
  fn: rx('lambda|serverless|\\bfunctions?\\b'),
  queue: rx('\\bsqs\\b|queue|rabbit|activemq|\\bmq\\b'),
  topic: rx('\\bsns\\b|\\btopic\\b|pub.?sub|eventbridge|event bus|notification'),
  stream: rx('kinesis|kafka|\\bmsk\\b|\\bstream'),
  objectstore: rx('\\bs3\\b|bucket|object storage|blob|glacier|\\befs\\b|\\bebs\\b|file storage'),
  search: rx('opensearch|elasticsearch|elastic|algolia|solr|search'),
  warehouse: rx('redshift|warehouse|athena|bigquery|snowflake|data lake|\\bglue\\b'),
  nosql: rx('dynamo|mongo|documentdb|keyspaces|cassandra|neptune|timestream|nosql'),
  sql: rx('\\brds\\b|aurora|postgres|mysql|maria|\\bsql\\b|oracle'),
  cache: rx('redis|memcache|elasticache|\\bcache\\b'),
  worker: rx('worker|consumer|processor|\\bjobs?\\b|cron|scheduler|batch|\\betl\\b|pipeline'),
  external: rx('stripe|paypal|twilio|sendgrid|braintree|adyen|third.?party|webhook'),
};

/** What a component is: its icon and name say it precisely; its drawing kind is the fallback. */
export function archTypeOf(n: ArchNode): ArchType {
  const text = `${n.name} ${n.technology ?? ''} ${n.icon ?? ''}`;
  const has = (r: RegExp) => r.test(text);
  // Words in a name are weak evidence. For a component drawn as a service (or with no kind), only its technology, its icon and the LAST word of
  // its name (the noun it is: "Redis Cache", "Email Worker") say what it is. "Notification Service", "Search Service", "Cache Warmer",
  // "Job Board Service" and "Email Topic Sync" are services: the other words only describe what they work on.
  const loose = n.kind === 'SERVICE' || n.kind === 'GENERIC';
  const words = n.name.replace(/\([^)]*\)/g, ' ').split(/[^A-Za-z0-9]+/).filter((w) => w && !/^\d+$/.test(w));
  const head = words[words.length - 1] ?? '';
  const hasData = (r: RegExp) => r.test(loose ? `${n.technology ?? ''} ${n.icon ?? ''} ${head}` : text);
  if (n.kind === 'CLIENT') return 'client';
  // A build or release pipeline is tooling, not a part of the running system.
  if (/\b(?:ci|cd|ci\/cd|build|release|deploy(?:ment)?)\b.*\bpipelines?\b/i.test(n.name)) return 'other';
  // Infrastructure that sits in front of services, most specific first.
  if (has(T.dns)) return 'dns';
  if (has(T.cdn)) return 'cdn';
  if (has(T.waf)) return 'waf';
  if (has(T.apigateway)) return 'apigateway';
  if (has(T.loadbalancer)) return 'loadbalancer';
  if (has(T.monitor)) return 'monitor';
  if (has(T.secrets)) return 'secrets';
  if (has(T.backup)) return 'backup';
  if (has(T.auth) && n.kind !== 'DATABASE') return 'auth';
  if (has(T.workflow)) return 'workflow';
  if (n.kind === 'EXTERNAL' || has(T.external)) return 'external';
  // A component whose name ends in worker, consumer or processor is one, whatever data store its name mentions ("RabbitMQ Worker").
  if ((n.kind === 'SERVICE' || n.kind === 'GENERIC') && /(?:worker|consumer|processor)s?$/i.test(n.name.trim())) return 'worker';
  // A worker or consumer is a worker even when it was drawn with the queue shape ("Queue Worker").
  if (n.kind === 'QUEUE' && /\b(?:worker|consumer|processor)s?\b/i.test(`${n.name} ${n.technology ?? ''}`) && !/\b(?:sqs|sns|kinesis|kafka|rabbitmq|eventbridge|pub\/?sub|service bus)\b/i.test(`${n.technology ?? ''} ${n.icon ?? ''}`)) return 'worker';
  // Data and messaging: the kind is trusted, the name refines it.
  if (n.kind === 'CACHE') return 'cache';
  if (n.kind === 'QUEUE') return has(T.stream) ? 'stream' : has(T.topic) ? 'topic' : 'queue';
  if (n.kind === 'STORAGE') return 'objectstore';
  if (n.kind === 'DATABASE') return has(T.warehouse) ? 'warehouse' : has(T.search) ? 'search' : has(T.nosql) ? 'nosql' : 'sql';
  if (hasData(T.cache)) return 'cache';
  if (hasData(T.stream)) return 'stream';
  if (hasData(T.topic)) return 'topic';
  if (hasData(T.queue)) return 'queue';
  if (hasData(T.objectstore)) return 'objectstore';
  if (hasData(T.warehouse)) return 'warehouse';
  if (hasData(T.nosql)) return 'nosql';
  if (hasData(T.sql)) return 'sql';
  if (hasData(T.search)) return 'search';
  if (hasData(T.worker)) return 'worker';
  if (has(T.fn)) return 'function';
  if (n.kind === 'GATEWAY') return 'apigateway';
  if (n.kind === 'SERVICE') return 'service';
  return 'other';
}

export type ConnectionLevel = 'ok' | 'discouraged' | 'wrong';
export interface ConnectionJudgement {
  level: ConnectionLevel;
  /** Why, in plain words (set when the level is not "ok"). */
  reason?: string;
  /** What is normally done instead. */
  instead?: string;
  /** The connection would be normal the other way round. */
  reversed?: boolean;
}

type Row = Partial<Record<ArchType, ConnectionLevel | [ConnectionLevel, string]>>;

const APP: ArchType[] = ['service', 'function'];
const DATA: ArchType[] = ['sql', 'nosql', 'search', 'warehouse'];
const MESSAGING: ArchType[] = ['queue', 'topic', 'stream'];
const ok = (...types: ArchType[]): Row => Object.fromEntries(types.map((t) => [t, 'ok' as const]));

/** Every connection this file allows; anything not listed is judged wrong. Entries with a note are "discouraged": possible, but worth a second look. */
const RULES: Partial<Record<ArchType, Row>> = {
  client: { ...ok('dns', 'cdn', 'waf', 'loadbalancer', 'apigateway', 'auth', 'objectstore'), service: ['discouraged', 'goes straight to a service with no gateway or load balancer in front'], function: ['discouraged', 'calls a function directly instead of through a gateway'], external: ['discouraged', 'calls a third-party service directly (check that keys are not exposed)'] },
  dns: ok('cdn', 'waf', 'loadbalancer', 'apigateway', 'objectstore'),
  cdn: { ...ok('waf', 'loadbalancer', 'apigateway', 'objectstore'), service: ['discouraged', 'forwards straight to a service instead of an origin such as a load balancer or API gateway'], function: ['discouraged', 'forwards straight to a function instead of an API gateway'] },
  waf: ok('cdn', 'loadbalancer', 'apigateway'),
  loadbalancer: { ...ok('service', 'function', 'loadbalancer'), apigateway: ['discouraged', 'a load balancer in front of an API gateway is unusual'] },
  apigateway: {
    ...ok('service', 'function', 'loadbalancer', 'auth', 'workflow', 'queue', 'topic', 'stream', 'apigateway'),
    nosql: ['discouraged', 'writes straight to a table through a direct service integration (valid for simple reads and writes; put logic in a service otherwise)'],
    objectstore: ['discouraged', 'reads or writes storage through a direct service integration (valid for simple proxying)'],
    external: ['discouraged', 'proxies straight to a third-party API (check authentication, timeouts and what is passed on)'],
  },
  auth: ok('sql', 'nosql', 'external', 'function'),
  service: ok(...APP, 'worker', 'workflow', 'auth', 'cache', ...DATA, 'objectstore', ...MESSAGING, 'external', 'monitor', 'secrets', 'loadbalancer', 'apigateway'),
  function: ok(...APP, 'worker', 'workflow', 'auth', 'cache', ...DATA, 'objectstore', ...MESSAGING, 'external', 'monitor', 'secrets', 'loadbalancer', 'apigateway'),
  worker: ok(...APP, 'cache', ...DATA, 'objectstore', ...MESSAGING, 'external', 'monitor', 'secrets', 'workflow'),
  workflow: ok(...APP, 'worker', ...DATA, 'objectstore', ...MESSAGING, 'external', 'monitor'),
  queue: ok(...APP, 'worker', 'workflow', 'queue'),
  topic: ok(...APP, 'worker', 'workflow', 'queue', 'topic', 'external'),
  stream: ok(...APP, 'worker', 'workflow', 'queue', 'topic', 'warehouse', 'objectstore', 'stream'),
  cache: ok('sql', 'nosql', 'search'),
  sql: ok('backup', 'sql', 'warehouse', 'stream', 'objectstore'),
  nosql: ok('backup', 'nosql', 'stream', 'warehouse', 'objectstore'),
  search: ok('backup'),
  warehouse: ok('objectstore', 'backup'),
  objectstore: ok('objectstore', 'backup', 'function', 'queue', 'topic', 'worker', 'warehouse', 'cdn'),
  monitor: ok('topic', 'external'),
  external: ok('apigateway', 'loadbalancer', ...APP, 'queue', 'topic'),
  backup: ok('objectstore'),
};

/** Why a connection between these types is wrong, and what is normally done. */
function wrongBecause(from: ArchType, to: ArchType): Pick<ConnectionJudgement, 'reason' | 'instead'> {
  const f = TYPE_LABEL[from];
  const t = TYPE_LABEL[to];
  if (from === 'dns') return { reason: 'DNS only turns names into addresses; it does not forward requests to your services.', instead: 'Point DNS at the CDN, firewall, load balancer or API gateway, and let that call the service.' };
  if (from === 'loadbalancer' || from === 'cdn' || from === 'waf') {
    const what = from === 'loadbalancer' ? 'A load balancer only spreads requests across services' : from === 'cdn' ? 'A CDN only fetches from an origin and caches the answer' : 'A firewall only filters requests on their way in';
    return { reason: `${what}; it does not talk to ${t}.`, instead: 'Let the service behind it talk to that.' };
  }
  if (from === 'client') return { reason: `A client must never reach ${t} directly.`, instead: 'Go through a gateway or load balancer to a service.' };
  if (DATA.includes(from) || from === 'objectstore' || from === 'cache' || from === 'secrets' || from === 'monitor' || from === 'backup') {
    return { reason: `${f[0]!.toUpperCase()}${f.slice(1)} does not call ${t}: it only receives requests.`, instead: 'Draw the arrow from the component that uses it.' };
  }
  if (MESSAGING.includes(from)) return { reason: `${f[0]!.toUpperCase()}${f.slice(1)} delivers messages to the services that consume them, not to ${t}.`, instead: 'Connect it to the consumer.' };
  if (to === 'client') return { reason: 'Nothing in the backend calls a client; responses travel back along the same connection.', instead: 'Remove the arrow, or use a push service for notifications.' };
  if (to === 'dns' || to === 'cdn' || to === 'waf') return { reason: `${t[0]!.toUpperCase()}${t.slice(1)} sits in front of your system; a service does not call it.`, instead: 'Draw the arrow from the client toward it.' };
  return { reason: `${f[0]!.toUpperCase()}${f.slice(1)} does not normally call ${t}.` };
}

/** Is a connection from one type to another normal, unusual (discouraged) or wrong? */
export function judgeConnection(from: ArchType, to: ArchType): ConnectionJudgement {
  // A component the model cannot place is not judged: it is not evidence that the connection is wrong.
  if (from === 'other' || to === 'other') return { level: 'ok' };
  const hit = RULES[from]?.[to];
  if (hit === 'ok') return { level: 'ok' };
  if (Array.isArray(hit)) return { level: hit[0], reason: `${TYPE_LABEL[from][0]!.toUpperCase()}${TYPE_LABEL[from].slice(1)} ${hit[1]}.` };
  const reversed = RULES[to]?.[from] === 'ok';
  const why = wrongBecause(from, to);
  return { level: 'wrong', ...why, ...(reversed ? { reversed: true, instead: why.instead ?? 'Usually the arrow goes the other way.' } : {}) };
}

/** The order a request travels through what stands in front of the services (nearest the client first). */
export const FRONT_DOOR_ORDER: ArchType[] = ['dns', 'cdn', 'waf', 'apigateway', 'loadbalancer'];

/** The component that hands requests to the services: an API gateway or a load balancer (the one nearest the services). */
export const SERVICE_FACING: ArchType[] = ['loadbalancer', 'apigateway'];
