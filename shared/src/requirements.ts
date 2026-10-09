import { z } from 'zod';
import { archTypeOf, judgeConnection, type ArchType } from './architecture.ts';
import { uuidSchema } from './graph.ts';

/**
 * Requirements: what a diagram has to do (functional) and how well it has to do it (non-functional). They belong to one diagram, are kept
 * apart from its drawing (editing one is not a new version), and are judged against the drawing by `evaluateRequirements`, the single place
 * that decides whether a requirement looks met. The advisor, the review and tinker all use that one function, so they cannot disagree.
 */
export const REQUIREMENT_KINDS = ['FUNCTIONAL', 'NON_FUNCTIONAL'] as const;
export const NFR_CATEGORIES = ['AVAILABILITY', 'PERFORMANCE', 'SCALABILITY', 'SECURITY', 'DURABILITY', 'CONSISTENCY', 'OBSERVABILITY', 'COMPLIANCE', 'COST', 'OTHER'] as const;
export const REQUIREMENT_PRIORITIES = ['MUST', 'SHOULD', 'COULD'] as const;

export const requirementKindSchema = z.enum(REQUIREMENT_KINDS);
export const nfrCategorySchema = z.enum(NFR_CATEGORIES);
export const requirementPrioritySchema = z.enum(REQUIREMENT_PRIORITIES);
export type RequirementKind = z.infer<typeof requirementKindSchema>;
export type NfrCategory = z.infer<typeof nfrCategorySchema>;
export type RequirementPriority = z.infer<typeof requirementPrioritySchema>;

export const MAX_REQUIREMENTS = 100;
const links = z.array(uuidSchema).max(30);

export const requirementSchema = z.strictObject({
  id: uuidSchema,
  kind: requirementKindSchema,
  /** Only non-functional requirements have a category. */
  category: nfrCategorySchema.nullable(),
  title: z.string().min(1).max(140),
  detail: z.string().max(1000).nullable(),
  /** The measurable part, as written: "99.9%", "under 200 ms", "10k requests per second". */
  target: z.string().max(80).nullable(),
  priority: requirementPrioritySchema,
  /** The components that deliver it, and the connections it is about. */
  nodeIds: links,
  edgeIds: links,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Requirement = z.infer<typeof requirementSchema>;

const textField = (max: number) => z.string().trim().max(max);
export const createRequirementRequestSchema = z
  .strictObject({
    kind: requirementKindSchema,
    category: nfrCategorySchema.optional(),
    title: textField(140).min(1),
    detail: textField(1000).optional(),
    target: textField(80).optional(),
    priority: requirementPrioritySchema.optional(),
    nodeIds: links.optional(),
    edgeIds: links.optional(),
  })
  .refine((r) => r.kind === 'NON_FUNCTIONAL' || r.category === undefined, { message: 'only non-functional requirements have a category', path: ['category'] });
export type CreateRequirementRequest = z.infer<typeof createRequirementRequestSchema>;

export const updateRequirementRequestSchema = z
  .strictObject({
    category: nfrCategorySchema.nullable().optional(),
    title: textField(140).min(1).optional(),
    detail: textField(1000).nullable().optional(),
    target: textField(80).nullable().optional(),
    priority: requirementPrioritySchema.optional(),
    nodeIds: links.optional(),
    edgeIds: links.optional(),
  })
  .refine((r) => Object.keys(r).length > 0, { message: 'nothing to change' });
export type UpdateRequirementRequest = z.infer<typeof updateRequirementRequestSchema>;

export const requirementListResponseSchema = z.strictObject({ requirements: z.array(requirementSchema) });

export const CATEGORY_LABEL: Record<NfrCategory, string> = {
  AVAILABILITY: 'Availability',
  PERFORMANCE: 'Performance',
  SCALABILITY: 'Scalability',
  SECURITY: 'Security',
  DURABILITY: 'Durability',
  CONSISTENCY: 'Consistency',
  OBSERVABILITY: 'Observability',
  COMPLIANCE: 'Compliance',
  COST: 'Cost',
  OTHER: 'Other',
};

// ---------------------------------------------------------------------------------------------------------------------
// Judging requirements against a drawing
// ---------------------------------------------------------------------------------------------------------------------

export interface EvalNode {
  id: string;
  name: string;
  kind: string; // CLIENT, GATEWAY, SERVICE, DATABASE, CACHE, QUEUE, STORAGE, EXTERNAL, GENERIC
  technology?: string | null | undefined;
  /** The catalog icon key, when there is one: the most reliable sign of what a component is. */
  icon?: string | null | undefined;
}
export interface EvalEdge {
  id: string;
  source: string;
  target: string;
}

/** MET: the drawing supports it. AT_RISK: something in the drawing works against it. GAP: something it needs is missing. UNCHECKED: cannot be judged from the drawing. */
export type RequirementStatus = 'MET' | 'AT_RISK' | 'GAP' | 'UNCHECKED';

/** A component to add, and where it connects, that would address a requirement. Every connection listed is one the architecture model calls normal. */
export interface RequirementFix {
  label: string;
  component: { name: string; kind: 'GATEWAY' | 'CACHE' | 'QUEUE' | 'STORAGE' | 'SERVICE' | 'DATABASE'; technology: string; icon: string };
  /** Existing components that should call the new one, and ones it should call. */
  callers: string[];
  callees: string[];
  relationship: string;
  /** A second component the new one needs to be useful: a queue or topic nobody reads is a problem, so it comes with its consumer. */
  companion?: RequirementFix['component'];
}

export interface RequirementCheck {
  requirementId: string;
  status: RequirementStatus;
  /** One line, in plain words, for a list. */
  summary: string;
  /** The components the judgement rests on (for "show on diagram"). */
  evidence: string[];
  fixes: RequirementFix[];
}

const MULTI = /\b(replica|replicas|standby|secondary|failover|multi.?az|multi.?region|cluster|autoscal\w*|auto.?scal\w*|ha)\b/i;
const BACKUP = /\b(backup|snapshot|point.?in.?time|pitr)\b/i;
const AUDIT = /(cloudtrail|audit|\bconfig\b)/i;

/** What the words of a functional requirement ask the system to be able to do, and what in a drawing would provide it. */
const CAPABILITIES: ReadonlyArray<{ id: string; ask: RegExp; provides: RegExp; types?: ArchType[]; label: string; add: RequirementFix['component']; callers: 'door' | 'services' | 'auth'; relationship: string }> = [
  { id: 'payments', ask: /payment|checkout|billing|invoice|subscription|refund|credit card|\bcard\b/i, provides: /pay|bill|checkout|stripe|invoice|subscription|braintree|adyen|razorpay/i, label: 'payments', add: { name: 'Payment Service', kind: 'SERVICE', technology: 'Payments', icon: 'ec2' }, callers: 'door', relationship: 'takes payments' },
  { id: 'search', ask: /search|find |filter|autocomplete|full.?text/i, provides: /search|opensearch|elastic|algolia|solr/i, types: ['search'], label: 'search', add: { name: 'Search Index', kind: 'DATABASE', technology: 'Amazon OpenSearch (multi-AZ)', icon: 'opensearch' }, callers: 'services', relationship: 'searches' },
  { id: 'notifications', ask: /notif|e-?mail|\bsms\b|push|alert|remind/i, provides: /notif|e-?mail|\bsms\b|\bses\b|\bsns\b|push|mail|twilio|sendgrid|alert/i, types: ['topic'], label: 'notifications', add: { name: 'Notifications', kind: 'QUEUE', technology: 'Amazon SNS', icon: 'sns' }, callers: 'services', relationship: 'publishes notifications' },
  { id: 'files', ask: /upload|download|\bfiles?\b|image|photo|video|document|attachment|media|export/i, provides: /s3|storage|bucket|media|blob|\bfiles?\b/i, types: ['objectstore'], label: 'file storage', add: { name: 'File Storage', kind: 'STORAGE', technology: 'Amazon S3', icon: 's3' }, callers: 'services', relationship: 'stores files' },
  { id: 'auth', ask: /sign.?in|sign.?up|log.?in|login|authenticat|authori[sz]|register|\bsso\b|password|identity|account/i, provides: /cognito|auth|identity|keycloak|okta|login/i, types: ['auth'], label: 'sign-in', add: { name: 'Authentication', kind: 'SERVICE', technology: 'AWS Cognito', icon: 'cognito' }, callers: 'auth', relationship: 'authenticates users' },
  { id: 'realtime', ask: /real.?time|live |chat|websocket|streaming|push updates/i, provides: /websocket|realtime|real-time|socket|chat|appsync|pubsub/i, types: ['stream'], label: 'real-time updates', add: { name: 'Realtime Gateway', kind: 'GATEWAY', technology: 'API Gateway (WebSocket)', icon: 'api-gateway' }, callers: 'door', relationship: 'keeps a live connection' },
  { id: 'analytics', ask: /report|analytic|dashboard|insight|business intelligence/i, provides: /analytic|report|warehouse|redshift|athena|quicksight|data lake|\bbi\b/i, types: ['warehouse'], label: 'reporting', add: { name: 'Analytics Warehouse', kind: 'DATABASE', technology: 'Amazon Redshift (multi-AZ)', icon: 'redshift' }, callers: 'services', relationship: 'loads data' },
  { id: 'background', ask: /schedul|\bcron\b|batch|background|asynchronous|\basync\b|retry|queue|jobs?\b/i, provides: /queue|worker|job|cron|scheduler|batch|sqs|kafka|kinesis|eventbridge|step functions/i, types: ['queue', 'worker', 'stream', 'workflow'], label: 'background work', add: { name: 'Job Queue', kind: 'QUEUE', technology: 'Amazon SQS', icon: 'sqs' }, callers: 'services', relationship: 'publishes jobs' },
  { id: 'ml', ask: /recommend|machine learning|\bml\b|predict|classif|\bai\b|personali[sz]/i, provides: /sagemaker|\bml\b|model|recommend|bedrock|inference|\bai\b/i, label: 'machine learning', add: { name: 'ML Service', kind: 'SERVICE', technology: 'Amazon SageMaker', icon: 'sagemaker' }, callers: 'services', relationship: 'asks for predictions' },
];

interface Typed extends EvalNode {
  type: ArchType;
}

interface Facts {
  nodes: Typed[];
  byId: Map<string, Typed>;
  edges: EvalEdge[];
  of(...types: ArchType[]): Typed[];
  /** What stands between the clients and the services, nearest the services last. */
  doors: Typed[];
  hasEdge(a: string, b: string): boolean;
  /** What is at the front of the system (firewall, else CDN, else DNS, else the clients). */
  front: Typed[];
}

const typed = (n: EvalNode): Typed => ({ ...n, type: archTypeOf({ name: n.name, kind: n.kind, technology: n.technology, icon: n.icon }) });
const text = (n: EvalNode) => `${n.name} ${n.technology ?? ''}`;

function factsOf(nodes: readonly EvalNode[], edges: readonly EvalEdge[]): Facts {
  const list = nodes.map(typed);
  const of = (...types: ArchType[]) => list.filter((n) => types.includes(n.type));
  const pair = new Set(edges.flatMap((e) => [`${e.source}|${e.target}`, `${e.target}|${e.source}`]));
  const front = of('waf').length > 0 ? of('waf') : of('cdn').length > 0 ? of('cdn') : of('dns').length > 0 ? of('dns') : of('client');
  return {
    nodes: list,
    byId: new Map(list.map((n) => [n.id, n])),
    edges: [...edges],
    of,
    doors: [...of('apigateway'), ...of('loadbalancer')],
    hasEdge: (a, b) => pair.has(`${a}|${b}`),
    front,
  };
}

const names = (ns: readonly EvalNode[], max = 3) => (ns.length <= max ? ns.map((n) => n.name).join(', ') : `${ns.slice(0, max).map((n) => n.name).join(', ')} and ${ns.length - max} more`);
const ids = (ns: readonly EvalNode[]) => ns.map((n) => n.id);

/**
 * A fix: a component to add and who connects to it. Only connections the architecture model calls normal are kept, so a suggestion can never
 * be the kind of arrow the review would then flag (a firewall calling a service, DNS pointing at a database...).
 */
function fix(label: string, component: RequirementFix['component'], callers: EvalNode[], callees: EvalNode[], relationship: string): RequirementFix {
  const added = archTypeOf({ name: component.name, kind: component.kind, technology: component.technology, icon: component.icon });
  const good = (from: ArchType, to: ArchType) => judgeConnection(from, to).level === 'ok';
  const messaging = ['queue', 'topic', 'stream'].includes(added);
  return {
    label,
    component,
    callers: ids(callers.filter((c) => good(typed(c).type, added))),
    callees: ids(callees.filter((c) => good(added, typed(c).type))),
    relationship,
    ...(messaging ? { companion: { name: `${component.name} Consumer`.slice(0, 120), kind: 'SERVICE' as const, technology: 'Worker', icon: 'lambda' } } : {}),
  };
}

/**
 * Who should call a new component that serves requests (a payment service, a sign-in service): the API gateway or load balancer in front of
 * the services, never a CDN, DNS or firewall. With none, the services that orchestrate it (orders, checkout, carts), and only then nothing.
 */
function requestCallers(f: Facts): Typed[] {
  const door = f.doors[f.doors.length - 1] ?? f.doors[0];
  if (door) return [door];
  return f.of('service', 'function').filter((s) => /order|checkout|cart|basket|booking|shop|store|account|customer/i.test(s.name)).slice(0, 2);
}

function percent(t: string): number | null {
  const m = /(\d{2,3}(?:\.\d+)?)\s*%/.exec(t);
  return m ? Number(m[1]) : null;
}

type Judge = Pick<RequirementCheck, 'status' | 'summary' | 'evidence' | 'fixes'>;
const done = (summary: string, evidence: EvalNode[] = []): Judge => ({ status: 'MET', summary, evidence: ids(evidence), fixes: [] });
const risk = (summary: string, evidence: EvalNode[], fixes: RequirementFix[] = []): Judge => ({ status: 'AT_RISK', summary, evidence: ids(evidence), fixes });
const gap = (summary: string, fixes: RequirementFix[] = [], evidence: EvalNode[] = []): Judge => ({ status: 'GAP', summary, evidence: ids(evidence), fixes });
const unchecked = (summary: string): Judge => ({ status: 'UNCHECKED', summary, evidence: [], fixes: [] });
const sentence = (problems: string[]) => `${problems[0]![0]!.toUpperCase()}${problems[0]!.slice(1)}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}.`;

function judgeFunctional(r: Requirement, f: Facts): Judge {
  const linked = r.nodeIds.map((id) => f.byId.get(id)).filter((n): n is Typed => !!n);
  if (r.nodeIds.length > 0 && linked.length === 0) return gap('Every component it was linked to has been removed. Link the ones that deliver it now.');
  if (linked.length > 0) return done(`Delivered by ${names(linked)}.`, linked);

  const words = `${r.title} ${r.detail ?? ''}`;
  const wanted = CAPABILITIES.filter((c) => c.ask.test(words));
  if (wanted.length === 0) return unchecked('Link the components that deliver this, so it can be checked.');
  const missing: RequirementFix[] = [];
  const present: Typed[] = [];
  const apps = f.of('service', 'function');
  for (const c of wanted) {
    const found = f.nodes.filter((n) => c.provides.test(text(n)) || (c.types ?? []).includes(n.type));
    if (found.length > 0) {
      present.push(...found);
      continue;
    }
    const callers = c.callers === 'door' ? requestCallers(f) : c.callers === 'auth' ? (f.of('apigateway').length > 0 ? f.of('apigateway').slice(0, 1) : f.of('client').slice(0, 1)) : apps;
    // A component that serves requests with nothing to hand it requests would sit alone: suggest the gateway it needs first, in the reason.
    const reached = c.id === 'realtime' ? apps.filter((a) => !callers.some((x) => x.id === a.id)).slice(0, 2) : [];
    missing.push(fix(`Add ${c.add.name}`, c.add, callers.slice(0, 4), reached, c.relationship));
  }
  if (missing.length > 0) return gap(`Nothing in the diagram looks like it provides ${wanted.map((c) => c.label).join(' and ')}.`, missing, present);
  return done(`Looks covered by ${names(present)}. Link it to confirm.`, present);
}

function judgeNonFunctional(r: Requirement, f: Facts): Judge {
  const t = `${r.title} ${r.detail ?? ''} ${r.target ?? ''}`;
  const apps = f.of('service', 'function');
  const clients = f.of('client');
  const data = f.of('sql', 'nosql', 'search');
  const category = r.category ?? 'OTHER';
  // Redundant by its own words ("multi-AZ"), or because a replica or standby is connected to it.
  const redundant = (n: EvalNode) => MULTI.test(text(n)) || f.nodes.some((o) => o.id !== n.id && MULTI.test(text(o)) && f.hasEdge(n.id, o.id));

  switch (category) {
    case 'AVAILABILITY': {
      if (f.nodes.length === 0) return unchecked('Nothing is drawn yet.');
      const problems: string[] = [];
      const evidence: EvalNode[] = [];
      const fixes: RequirementFix[] = [];
      const strict = (percent(t) ?? 99) >= 99.9;
      if (apps.length > 0 && f.doors.length === 0) {
        problems.push('requests reach the services with no load balancer or API gateway in front');
        fixes.push(fix('Add a load balancer', { name: 'Load Balancer', kind: 'GATEWAY', technology: 'Application Load Balancer', icon: 'alb' }, f.front.slice(0, 3), apps.slice(0, 6), 'balances traffic'));
        evidence.push(...apps.slice(0, 3));
      }
      // A search index is derived data that can be rebuilt; the stores that hold the data are the ones that need a standby.
      const single = f.of('sql', 'nosql').filter((d) => !redundant(d));
      if (single.length > 0) {
        problems.push(`${names(single)} ${single.length === 1 ? 'has' : 'have'} no replica or multi-AZ setup`);
        evidence.push(...single);
        const db = single[0]!;
        fixes.push(fix(`Add a replica of ${db.name}`, { name: `${db.name} Replica`.slice(0, 120), kind: 'DATABASE', technology: db.technology ?? 'Replica', icon: 'rds' }, [db], [], 'replicates to'));
      }
      if (strict && apps.length === 1 && !redundant(apps[0]!)) {
        problems.push(`${apps[0]!.name} is the only service, so it is a single point of failure`);
        evidence.push(apps[0]!);
        const door = f.doors[f.doors.length - 1];
        fixes.push(fix(`Run a second instance of ${apps[0]!.name}`, { name: `${apps[0]!.name} Replica`.slice(0, 120), kind: 'SERVICE', technology: 'Second instance', icon: 'ec2' }, door ? [door] : [], [], 'routes requests'));
      }
      return problems.length === 0 ? done('Redundancy is in place where it matters.', [...f.doors, ...data]) : risk(sentence(problems), evidence, fixes);
    }
    case 'PERFORMANCE': {
      if (f.nodes.length === 0) return unchecked('Nothing is drawn yet.');
      const problems: string[] = [];
      const evidence: EvalNode[] = [];
      const fixes: RequirementFix[] = [];
      const caches = f.of('cache');
      const readers = apps.filter((s) => data.some((d) => f.hasEdge(s.id, d.id)));
      if (readers.length > 0 && caches.length === 0) {
        problems.push(`${names(readers)} read${readers.length === 1 ? 's' : ''} from a database with no cache in between`);
        evidence.push(...readers);
        fixes.push(fix('Add a cache', { name: 'Cache', kind: 'CACHE', technology: 'ElastiCache / Redis', icon: 'redis' }, readers.slice(0, 4), [], 'caches reads'));
      }
      // (A long chain of calls is reported, with its own fix, by the advisor's "services in a row" finding.)
      // Files that users download directly (static assets, media), not storage that only the services write to.
      const served = f.of('objectstore').filter((s) => /static|asset|media|site|web|public|image|cdn/i.test(text(s)) || clients.some((c) => f.hasEdge(c.id, s.id)));
      if (served.length > 0 && clients.length > 0 && f.of('cdn').length === 0) {
        problems.push('files are served with no CDN in front');
        fixes.push(fix('Add a CDN', { name: 'CDN', kind: 'GATEWAY', technology: 'Amazon CloudFront', icon: 'cloudfront' }, f.of('dns').length > 0 ? f.of('dns') : clients.slice(0, 3), f.of('waf').concat(f.doors).slice(0, 1).concat(f.of('objectstore').slice(0, 1)), 'serves cached content'));
      }
      return problems.length === 0 ? done('No obvious slow path: reads are cached and chains are short.', caches) : risk(sentence(problems), evidence, fixes);
    }
    case 'SCALABILITY': {
      if (apps.length === 0) return unchecked('Add the services first.');
      const problems: string[] = [];
      const fixes: RequirementFix[] = [];
      if (f.doors.length === 0) {
        problems.push('there is no load balancer or API gateway to spread requests across instances');
        fixes.push(fix('Add a load balancer', { name: 'Load Balancer', kind: 'GATEWAY', technology: 'Application Load Balancer', icon: 'alb' }, f.front.slice(0, 3), apps.slice(0, 6), 'balances traffic'));
      }
      if (f.of('queue', 'topic', 'stream').length === 0 && apps.length > 1) {
        problems.push('there is no queue to absorb bursts between services');
        fixes.push(fix('Add a queue', { name: 'Job Queue', kind: 'QUEUE', technology: 'Amazon SQS', icon: 'sqs' }, apps.slice(0, 1), [], 'publishes work'));
      }
      return problems.length === 0 ? done('Requests are balanced and work can be queued.', [...f.doors, ...f.of('queue', 'topic', 'stream')]) : risk(sentence(problems), apps.slice(0, 3), fixes);
    }
    case 'SECURITY': {
      if (f.nodes.length === 0) return unchecked('Nothing is drawn yet.');
      const problems: string[] = [];
      const fixes: RequirementFix[] = [];
      const hasAuth = f.of('auth').length > 0;
      const guarded = f.of('waf', 'cdn').length > 0;
      const direct = clients.filter((c) => f.nodes.some((d) => ['sql', 'nosql', 'cache', 'search', 'warehouse', 'queue'].includes(d.type) && f.hasEdge(c.id, d.id)));
      if (direct.length > 0) problems.push(`${names(direct)} talk${direct.length === 1 ? 's' : ''} straight to a data store`);
      if (clients.length > 0 && !hasAuth) {
        problems.push('nothing handles sign-in');
        fixes.push(fix('Add authentication', { name: 'Authentication', kind: 'SERVICE', technology: 'AWS Cognito', icon: 'cognito' }, f.of('apigateway').length > 0 ? f.of('apigateway').slice(0, 1) : clients.slice(0, 1), [], 'authenticates users'));
      }
      if (clients.length > 0 && !guarded) {
        problems.push('the public entry has no firewall or CDN');
        const behind = f.doors.slice(0, 1);
        fixes.push(fix('Add a firewall', { name: 'Web Firewall', kind: 'GATEWAY', technology: 'AWS WAF', icon: 'waf' }, f.of('dns').length > 0 ? f.of('dns') : clients.slice(0, 3), behind, 'filters requests'));
      }
      return problems.length === 0 ? done('Sign-in and edge protection are present.', f.of('auth', 'waf', 'cdn')) : risk(sentence(problems), direct, fixes);
    }
    case 'DURABILITY': {
      const stores = [...data, ...f.of('objectstore')];
      if (stores.length === 0) return unchecked('There is no data store in the diagram yet.');
      const unprotected = stores.filter((s) => !redundant(s) && !BACKUP.test(text(s)));
      const hasBackup = f.of('backup').length > 0;
      if (unprotected.length === 0 || hasBackup) return done(hasBackup ? 'A backup service is in the diagram.' : 'Data stores are replicated.', stores);
      return risk(`${names(unprotected)} ${unprotected.length === 1 ? 'has' : 'have'} no backup or replica.`, unprotected, [fix('Add backups', { name: 'Backups', kind: 'STORAGE', technology: 'AWS Backup', icon: 'backup' }, unprotected.filter((s) => s.type !== 'search').slice(0, 4), [], 'is backed up to')]);
    }
    case 'CONSISTENCY': {
      const strong = /strong|strict|linear|immediate|acid|transaction/i.test(t);
      const caches = f.of('cache');
      if (strong && caches.length > 0) return risk(`${names(caches)} can serve stale data, which works against ${r.target ?? 'strong consistency'}. Decide how it is invalidated.`, caches);
      if (data.length === 0) return unchecked('There is no data store in the diagram yet.');
      return done(strong ? 'No cache in the way of reading what was just written.' : 'Nothing in the diagram works against it.', data);
    }
    case 'OBSERVABILITY': {
      if (apps.length === 0 && f.nodes.length === 0) return unchecked('Nothing is drawn yet.');
      const monitors = f.of('monitor');
      return monitors.length > 0 ? done(`${names(monitors)} watches the system.`, monitors) : gap('Nothing collects metrics, logs or traces.', [fix('Add monitoring', { name: 'Monitoring', kind: 'SERVICE', technology: 'Amazon CloudWatch', icon: 'cloudwatch' }, apps.slice(0, 6), [], 'sends metrics and logs')]);
    }
    case 'COMPLIANCE': {
      const audit = f.nodes.some((n) => AUDIT.test(text(n)));
      const keys = f.of('secrets').length > 0;
      if (audit && keys) return done('Auditing and key management are in the diagram.', f.nodes.filter((n) => AUDIT.test(text(n)) || n.type === 'secrets'));
      const fixes: RequirementFix[] = [];
      const stores = [...data, ...f.of('objectstore')].slice(0, 4);
      if (!audit) fixes.push(fix('Add audit logging', { name: 'Audit Log', kind: 'SERVICE', technology: 'AWS CloudTrail', icon: 'cloudtrail' }, apps.slice(0, 4), [], 'records activity'));
      if (!keys && apps.length > 0) fixes.push(fix('Add key management', { name: 'Key Management', kind: 'SERVICE', technology: 'AWS KMS', icon: 'kms' }, apps.slice(0, 4), [], 'encrypts with'));
      void stores;
      return risk(`${!audit && !keys ? 'No audit logging or key management' : !audit ? 'No audit logging' : 'No key management'} is drawn.`, apps.slice(0, 2), fixes);
    }
    case 'COST':
      return unchecked('Cost cannot be judged from a diagram. Review it with real usage numbers.');
    default:
      return unchecked(r.nodeIds.length > 0 ? 'Linked to components; judge it by hand.' : 'Link the components it concerns, and judge it by hand.');
  }
}

/** Judge every requirement against the drawing. Pure and deterministic: the same drawing and requirements always give the same answers. */
export function evaluateRequirements(nodes: readonly EvalNode[], edges: readonly EvalEdge[], requirements: readonly Requirement[]): RequirementCheck[] {
  const f = factsOf(nodes, edges);
  return requirements.map((r) => ({ requirementId: r.id, ...(r.kind === 'FUNCTIONAL' ? judgeFunctional(r, f) : judgeNonFunctional(r, f)) }));
}

/** How many of each status: for headings and the readiness score. */
export function summariseChecks(checks: readonly RequirementCheck[]): Record<RequirementStatus, number> {
  const out: Record<RequirementStatus, number> = { MET: 0, AT_RISK: 0, GAP: 0, UNCHECKED: 0 };
  for (const c of checks) out[c.status] += 1;
  return out;
}

export const STATUS_LABEL: Record<RequirementStatus, string> = { MET: 'Looks met', AT_RISK: 'At risk', GAP: 'Not covered', UNCHECKED: 'Not checked' };

/** The requirements as plain text for a model prompt or a chat answer: kind, category, target, priority, and how the drawing stands. */
export function renderRequirements(requirements: readonly Requirement[], checks: readonly RequirementCheck[], nodeName: (id: string) => string | undefined): string {
  if (requirements.length === 0) return '';
  const byId = new Map(checks.map((c) => [c.requirementId, c]));
  const line = (r: Requirement) => {
    const c = byId.get(r.id);
    const linked = r.nodeIds.map(nodeName).filter(Boolean).join(', ');
    return `- [${r.priority}] ${r.title}${r.target ? ` (target: ${r.target})` : ''}${r.category ? ` {${CATEGORY_LABEL[r.category]}}` : ''}${linked ? ` -> ${linked}` : ''}: ${c ? `${STATUS_LABEL[c.status]}. ${c.summary}` : 'not checked'}`;
  };
  const fr = requirements.filter((r) => r.kind === 'FUNCTIONAL');
  const nfr = requirements.filter((r) => r.kind === 'NON_FUNCTIONAL');
  return [fr.length ? `Functional requirements:\n${fr.map(line).join('\n')}` : '', nfr.length ? `Non-functional requirements:\n${nfr.map(line).join('\n')}` : ''].filter(Boolean).join('\n');
}
