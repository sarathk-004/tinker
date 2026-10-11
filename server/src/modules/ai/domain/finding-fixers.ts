import { judgeConnection, type Finding, type FixAction, type GraphNode } from '@tinker/shared';
import type { DiagramDoc } from '../../diagrams/domain/index.ts';
import { buildAliases, markGuess, type AliasMap, type PlanStep } from './plan.ts';
import { typeOfNode } from './system-model.ts';
import { suggestWiringFor } from './wiring.ts';

/**
 * The deterministic fix for every kind of advisor finding that has a mechanical fix. A fixer reads the finding (which components it is
 * about) and the diagram, and returns a plan for the person to confirm. No model is involved, so "Fix this" works with no AI at all.
 * `FIXED_RULES` is the list a test checks against the advisor's rules: a rule that is neither here nor handled by its own request
 * is a gap, and the test says so.
 */
export interface FixPlan {
  question: string;
  steps: PlanStep[];
}

type Fixer = (ctx: Ctx) => FixPlan | null;
interface Ctx {
  doc: DiagramDoc;
  finding: Finding;
  aliases: AliasMap;
  node: (id: string) => GraphNode | undefined;
  alias: (id: string) => string;
  /** The alias of the connection from a to b (either direction when `either`), if there is one. */
  edgeBetween: (a: string, b: string, either?: boolean) => string | undefined;
}

const QUEUE_TECH = 'Amazon SQS';
const done = (question: string, steps: PlanStep[]): FixPlan | null => (steps.length === 0 ? null : { question: `${question} Do that?`, steps });
const isService = (n: GraphNode | undefined) => !!n && ['service', 'function', 'worker'].includes(typeOfNode(n));

/** Put a queue on a synchronous connection, so the caller no longer waits for the callee. */
function queueBetween(ctx: Ctx, a: string, b: string, why: string): FixPlan | null {
  const edge = ctx.edgeBetween(a, b);
  if (!edge) return null;
  const na = ctx.node(a)!.name;
  const nb = ctx.node(b)!.name;
  return done(`${why} I would put a queue between ${na} and ${nb}, so ${na} hands the work over and carries on.`, [
    { type: 'INSERT_BETWEEN', name: `${nb} Queue`, source: ctx.alias(a), target: ctx.alias(b), edge },
  ]);
}

const FIXERS: Record<string, Fixer> = {
  'client-to-data-store': (c) => {
    const [client, store] = c.finding.nodeIds as [string, string];
    const edge = c.edgeBetween(client, store);
    if (!edge) return null;
    const service = c.doc.graph.nodes.find((n) => isService(n) && c.edgeBetween(client, n.id) !== undefined) ?? c.doc.graph.nodes.find((n) => isService(n));
    const steps: PlanStep[] = [{ type: 'DISCONNECT', edge }];
    if (service && !c.edgeBetween(service.id, store)) steps.push({ type: 'CONNECT', source: c.alias(service.id), target: c.alias(store), relationship: 'reads and writes' });
    return done(`${c.node(client)!.name} should not reach ${c.node(store)!.name} directly. I would remove that connection${service ? ` and let ${service.name} be the only one that uses it` : ''}.`, steps);
  },

  'bypasses-gateway': (c) => {
    const [client, target] = c.finding.nodeIds as [string, string];
    const edge = c.edgeBetween(client, target);
    if (!edge) return null;
    const gateway = ['apigateway', 'loadbalancer'].map((t) => c.doc.graph.nodes.find((n) => typeOfNode(n) === t)).find((n) => !!n);
    const steps: PlanStep[] = [{ type: 'DISCONNECT', edge }];
    const via = gateway ? c.alias(gateway.id) : 'new1';
    if (!gateway) steps.push({ type: 'ADD_NODE', as: 'new1', name: 'API Gateway', kind: 'GATEWAY', technology: 'Amazon API Gateway' });
    if (!gateway || !c.edgeBetween(client, gateway.id)) steps.push({ type: 'CONNECT', source: c.alias(client), target: via, relationship: 'HTTPS' });
    if (!gateway || !c.edgeBetween(gateway.id, target)) steps.push({ type: 'CONNECT', source: via, target: c.alias(target), relationship: 'routes requests' });
    const name = gateway?.name ?? 'an API gateway';
    return done(`${c.node(client)!.name} reaches ${c.node(target)!.name} around the gateway. I would remove the direct connection and send it through ${name}${gateway ? '' : ' (adding one)'}.`, steps);
  },

  'queue-without-consumer': (c) => {
    const q = c.node(c.finding.nodeIds[0]!)!;
    const producers = new Set(c.finding.nodeIds.slice(1));
    const worker = c.doc.graph.nodes.find((n) => typeOfNode(n) === 'worker' && !producers.has(n.id) && !c.edgeBetween(q.id, n.id, true));
    if (worker) return done(`Nothing reads from ${q.name}, so its messages pile up. I would connect it to ${worker.name}, which can process them.`, [{ type: 'CONNECT', source: c.alias(q.id), target: c.alias(worker.id), relationship: 'delivers events' }]);
    return done(`Nothing reads from ${q.name}, so its messages pile up. I would add a worker that takes them out and processes them.`, [
      { type: 'ADD_NODE', as: 'new1', name: `${q.name} Worker`.slice(0, 120), kind: 'SERVICE', technology: 'Worker' },
      { type: 'CONNECT', source: c.alias(q.id), target: 'new1', relationship: 'delivers events' },
    ]);
  },

  'queue-without-producer': (c) => {
    const q = c.node(c.finding.nodeIds[0]!)!;
    const consumers = new Set(c.finding.nodeIds.slice(1));
    const producer = c.doc.graph.nodes.find((n) => ['service', 'function', 'apigateway'].includes(typeOfNode(n)) && !consumers.has(n.id) && !c.edgeBetween(n.id, q.id, true));
    if (!producer) return null;
    return done(`Nothing sends to ${q.name}, so its consumers wait for nothing. I would have ${producer.name} publish to it.`, [{ type: 'CONNECT', source: c.alias(producer.id), target: c.alias(q.id), relationship: 'publishes events' }]);
  },

  'no-edge-protection': (c) => {
    const gateway = c.finding.nodeIds[0]!;
    const incoming = c.doc.graph.edges.find((e) => e.targetNodeId === gateway && ['client', 'dns', 'cdn'].includes(typeOfNode(c.node(e.sourceNodeId)!)));
    const steps: PlanStep[] = [{ type: 'ADD_NODE', as: 'new1', name: 'AWS WAF', kind: 'GATEWAY', technology: 'AWS WAF' }];
    if (incoming) {
      steps.push({ type: 'DISCONNECT', edge: c.aliases.edgeToAlias.get(incoming.id)! });
      steps.push({ type: 'CONNECT', source: c.alias(incoming.sourceNodeId), target: 'new1', relationship: 'HTTPS' });
    }
    steps.push({ type: 'CONNECT', source: 'new1', target: c.alias(gateway), relationship: 'passes filtered requests' });
    return done(`${c.node(gateway)!.name} is open to the whole internet with nothing filtering abusive traffic. I would add a web application firewall in front of it.`, steps);
  },

  'circular-dependency': (c) => {
    const group = new Set(c.finding.nodeIds);
    const inside = [...c.doc.graph.edges].reverse().filter((e) => group.has(e.sourceNodeId) && group.has(e.targetNodeId));
    const level = (e: (typeof inside)[number]) => judgeConnection(typeOfNode(c.node(e.sourceNodeId)!), typeOfNode(c.node(e.targetNodeId)!));
    // Connections that are not normal are what usually closes a loop: remove all of them first.
    const wrong = inside.filter((e) => level(e).level === 'wrong');
    if (wrong.length > 0) {
      return done(`${wrong.length === 1 ? 'A connection' : `${wrong.length} connections`} in this loop ${wrong.length === 1 ? 'is' : 'are'} not normal (${c.node(wrong[0]!.sourceNodeId)!.name} to ${c.node(wrong[0]!.targetNodeId)!.name}: ${level(wrong[0]!).reason ?? ''}). I would remove ${wrong.length === 1 ? 'it' : 'them'}.`, wrong.map((e) => ({ type: 'DISCONNECT' as const, edge: c.aliases.edgeToAlias.get(e.id)! })));
    }
    const calls = inside.find((e) => isService(c.node(e.sourceNodeId)) && isService(c.node(e.targetNodeId)));
    if (calls) return queueBetween(c, calls.sourceNodeId, calls.targetNodeId, 'These components call each other in a loop.');
    // Not services calling each other: the unusual connection (or, failing that, the last one drawn) is the one to remove.
    const odd = inside.find((e) => level(e).level === 'discouraged') ?? inside[0];
    return odd ? done(`${c.node(odd.sourceNodeId)!.name} to ${c.node(odd.targetNodeId)!.name} closes a loop between these components. I would remove that connection.`, [{ type: 'DISCONNECT', edge: c.aliases.edgeToAlias.get(odd.id)! }]) : null;
  },

  'long-synchronous-chain': (c) => {
    const chain = new Set(c.finding.nodeIds);
    const edge = [...c.doc.graph.edges].reverse().find((e) => chain.has(e.sourceNodeId) && chain.has(e.targetNodeId));
    return edge ? queueBetween(c, edge.sourceNodeId, edge.targetNodeId, 'A request waits on every step of a long chain.') : null;
  },

  'synchronous-fan-out': (c) => {
    const [hub, ...targets] = c.finding.nodeIds;
    const target = targets.find((t) => c.edgeBetween(hub!, t) && isService(c.node(t)));
    return target ? queueBetween(c, hub!, target, `${c.node(hub!)!.name} calls several services itself and waits for each.`) : null;
  },

  'database-single-point-of-failure': (c) => {
    const db = c.node(c.finding.nodeIds[0]!)!;
    if (!['sql', 'nosql'].includes(typeOfNode(db))) return null;
    return done(`${db.name} is a single point of failure. I would add a replica of it as a standby.`, [
      { type: 'ADD_NODE', as: 'new1', name: `${db.name} Replica`.slice(0, 120), kind: 'DATABASE', ...(db.technology ? { technology: db.technology } : {}) },
      { type: 'CONNECT', source: c.alias(db.id), target: 'new1', relationship: 'replicates to' },
    ]);
  },

  'service-fan-in': (c) => {
    const [service, ...dependents] = c.finding.nodeIds;
    const s = c.node(service!)!;
    const edges = dependents
      .map((d) => ({ d, edge: c.edgeBetween(d, service!) }))
      .filter((x): x is { d: string; edge: string } => !!x.edge && judgeConnection(typeOfNode(c.node(x.d)!), 'loadbalancer').level === 'ok');
    if (edges.length === 0) return null;
    const steps: PlanStep[] = [{ type: 'ADD_NODE', as: 'new1', name: `${s.name} Load Balancer`.slice(0, 120), kind: 'GATEWAY', technology: 'Elastic Load Balancing' }];
    for (const { d, edge } of edges) steps.push({ type: 'DISCONNECT', edge }, { type: 'CONNECT', source: c.alias(d), target: 'new1', relationship: 'routes requests' });
    steps.push({ type: 'CONNECT', source: 'new1', target: c.alias(service!), relationship: 'routes requests' });
    return done(`${edges.length} components all call ${s.name}. I would put a load balancer in front of it, so it can run as several instances.`, steps);
  },

  'external-dependency': (c) => {
    const [ext, ...callers] = c.finding.nodeIds;
    const calling = callers.filter((x) => c.edgeBetween(x, ext!));
    if (calling.length === 0) return null;
    const e = c.node(ext!)!;
    const names = calling.map((x) => c.node(x)!.name);
    const steps: PlanStep[] = [
      { type: 'ADD_NODE', as: 'new1', name: `${e.name} Queue`.slice(0, 120), kind: 'QUEUE', technology: QUEUE_TECH },
      { type: 'ADD_NODE', as: 'new2', name: `${e.name} Worker`.slice(0, 120), kind: 'SERVICE', technology: 'Worker' },
    ];
    for (const x of calling) steps.push({ type: 'DISCONNECT', edge: c.edgeBetween(x, ext!)! }, { type: 'CONNECT', source: c.alias(x), target: 'new1', relationship: 'publishes events' });
    steps.push({ type: 'CONNECT', source: 'new1', target: 'new2', relationship: 'delivers events' }, { type: 'CONNECT', source: 'new2', target: c.alias(ext!), relationship: 'calls the API' });
    return done(`${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`} wait${names.length === 1 ? 's' : ''} for ${e.name}, which you do not control. I would hand the calls to a queue and a worker, so nothing waits for it.`, steps);
  },

  'shared-database': (c) => {
    const [dbId, ...sharing] = c.finding.nodeIds;
    const db = c.node(dbId!)!;
    const second = sharing[sharing.length - 1];
    const edge = second ? c.edgeBetween(second, dbId!) : undefined;
    if (!second || !edge) return null;
    const owner = c.node(second)!;
    return done(`${sharing.length} services share ${db.name}. I would give ${owner.name} its own database, so they can change and scale separately.`, [
      { type: 'ADD_NODE', as: 'new1', name: `${owner.name} Database`.slice(0, 120), kind: 'DATABASE', ...(db.technology ? { technology: db.technology } : {}) },
      { type: 'DISCONNECT', edge },
      { type: 'CONNECT', source: c.alias(second), target: 'new1', relationship: 'reads and writes' },
    ]);
  },

  'no-observability': (c) => {
    const services = c.doc.graph.nodes.filter((n) => ['service', 'function', 'worker'].includes(typeOfNode(n))).slice(0, 6);
    const steps: PlanStep[] = [{ type: 'ADD_NODE', as: 'new1', name: 'CloudWatch', kind: 'SERVICE', technology: 'Amazon CloudWatch' }];
    for (const s of services) steps.push({ type: 'CONNECT', source: c.alias(s.id), target: 'new1', relationship: 'sends metrics and logs' });
    return done('Nothing collects logs, metrics or alerts, so users would notice a failure before you do. I would add monitoring and have the services report to it.', steps);
  },

  'unconnected-component': (c) => {
    const id = c.finding.nodeIds[0]!;
    const wiring = suggestWiringFor(c.doc, id);
    if (wiring.edges.length === 0) return done(`${c.node(id)!.name} is not connected to anything, and nothing in this diagram normally connects to it. I would remove it (you can add it back when its place is clear).`, [{ type: 'REMOVE_NODE', ref: c.alias(id) }]);
    const steps: PlanStep[] = [];
    let gatewayAlias: string | null = null;
    for (const e of wiring.edges) {
      const from = c.node(e.source)!;
      const to = c.node(e.target)!;
      if (typeOfNode(from) === 'client' && ['service', 'function'].includes(typeOfNode(to))) {
        // A client straight to a service is what the advisor calls "no gateway": go through one instead.
        const gw = c.doc.graph.nodes.find((n) => typeOfNode(n) === 'apigateway') ?? null;
        if (gw) gatewayAlias = c.alias(gw.id);
        else if (!gatewayAlias) {
          gatewayAlias = 'new1';
          steps.push({ type: 'ADD_NODE', as: 'new1', name: 'API Gateway', kind: 'GATEWAY', technology: 'Amazon API Gateway' });
        }
        steps.push({ type: 'CONNECT', source: c.alias(e.source), target: gatewayAlias, relationship: 'HTTPS' }, { type: 'CONNECT', source: gatewayAlias, target: c.alias(e.target), relationship: 'routes requests' });
      } else steps.push({ type: 'CONNECT', source: c.alias(e.source), target: c.alias(e.target), relationship: e.relationship });
    }
    return done(`${c.node(id)!.name} is not connected to anything. I would connect it the usual way.`, steps);
  },
};

/** Rules this registry fixes. */
export const FIXED_RULES = Object.keys(FIXERS);

const NODE_KIND: Record<string, 'GATEWAY' | 'CACHE' | 'QUEUE' | 'STORAGE' | 'SERVICE' | 'DATABASE'> = { gateway: 'GATEWAY', cache: 'CACHE', queue: 'QUEUE', storage: 'STORAGE', service: 'SERVICE', database: 'DATABASE' };

/** The one-click fix the advisor offers on a finding, as plan steps (so the same fix is available as a request, with no model). */
function stepsForAction(c: Ctx, action: FixAction): FixPlan | null {
  const comp = 'component' in action ? action.component : null;
  const add = (as: string): PlanStep => ({ type: 'ADD_NODE', as, name: comp!.label.slice(0, 120), kind: NODE_KIND[comp!.kind] ?? 'SERVICE', technology: comp!.technology });
  const known = (id: string) => c.aliases.nodeToAlias.has(id);
  switch (action.type) {
    case 'disconnect': {
      const edge = c.aliases.edgeToAlias.get(action.edgeId);
      if (!edge) return null;
      const steps: PlanStep[] = [{ type: 'DISCONNECT', edge }];
      const e = c.doc.graph.edges.find((x) => x.id === action.edgeId)!;
      const source = c.node(e.sourceNodeId);
      let tail = '';
      if (source && ['queue', 'topic', 'stream'].includes(typeOfNode(source)) && c.doc.graph.edges.filter((x) => x.sourceNodeId === source.id).length === 1) {
        // That was the only reader of the queue: give it a proper one, so its messages do not pile up.
        const reader = c.doc.graph.nodes.find((n) => typeOfNode(n) === 'worker' && !c.edgeBetween(source.id, n.id, true));
        if (reader) steps.push({ type: 'CONNECT', source: c.alias(source.id), target: c.alias(reader.id), relationship: 'delivers events' });
        else steps.push({ type: 'ADD_NODE', as: 'new1', name: `${source.name} Worker`.slice(0, 120), kind: 'SERVICE', technology: 'Worker' }, { type: 'CONNECT', source: c.alias(source.id), target: 'new1', relationship: 'delivers events' });
        tail = ` and let ${reader ? reader.name : 'a new worker'} read ${source.name} instead`;
      }
      return done(`${action.label}${tail}.`, steps);
    }
    case 'add':
      return done(`I would add ${comp!.label}.`, [add('new1')]);
    case 'addAfter':
      return known(action.from) ? done(`I would add ${comp!.label} and connect ${c.node(action.from)!.name} to it.`, [add('new1'), { type: 'CONNECT', source: c.alias(action.from), target: 'new1', relationship: action.relationship }]) : null;
    case 'addWired': {
      const steps: PlanStep[] = [add('new1')];
      for (const id of action.callers.filter(known)) steps.push({ type: 'CONNECT', source: c.alias(id), target: 'new1', relationship: action.relationship });
      for (const id of action.callees.filter(known)) steps.push({ type: 'CONNECT', source: 'new1', target: c.alias(id), relationship: action.relationship });
      if (action.companion) {
        const reader = c.doc.graph.nodes.find((n) => typeOfNode(n) === 'worker');
        if (reader) steps.push({ type: 'CONNECT', source: 'new1', target: c.alias(reader.id), relationship: 'delivers events' });
        else steps.push({ type: 'ADD_NODE', as: 'new2', name: action.companion.label.slice(0, 120), kind: 'SERVICE', technology: action.companion.technology }, { type: 'CONNECT', source: 'new1', target: 'new2', relationship: 'delivers events' });
      }
      return done(`I would add ${comp!.label}${action.companion ? ' and something that reads it' : ''} and wire ${action.companion ? 'them' : 'it'} in.`, steps);
    }
    case 'insertBetween': {
      if (!known(action.source) || !known(action.target)) return null;
      const edge = c.edgeBetween(action.source, action.target);
      if (edge) return done(`I would insert ${comp!.label} between ${c.node(action.source)!.name} and ${c.node(action.target)!.name}.`, [{ type: 'INSERT_BETWEEN', name: comp!.label.slice(0, 120), source: c.alias(action.source), target: c.alias(action.target), edge }]);
      return done(`I would add ${comp!.label} between ${c.node(action.source)!.name} and ${c.node(action.target)!.name}.`, [add('new1'), { type: 'CONNECT', source: c.alias(action.source), target: 'new1' }, { type: 'CONNECT', source: 'new1', target: c.alias(action.target) }]);
    }
  }
}

export function fixFinding(doc: DiagramDoc, finding: Finding): FixPlan | null {
  const fixer = FIXERS[finding.rule];
  if (!fixer && !finding.action) return null;
  const aliases = buildAliases(doc);
  const byId = new Map(doc.graph.nodes.map((n) => [n.id, n]));
  const alias = (id: string) => aliases.nodeToAlias.get(id)!;
  const edgeBetween = (a: string, b: string, either = false) => {
    const e = doc.graph.edges.find((x) => (x.sourceNodeId === a && x.targetNodeId === b) || (either && x.sourceNodeId === b && x.targetNodeId === a));
    return e ? aliases.edgeToAlias.get(e.id) : undefined;
  };
  if (!finding.nodeIds.every((id) => byId.has(id))) return null;
  const ctx = { doc, finding, aliases, node: (id: string) => byId.get(id), alias, edgeBetween };
  const plan = fixer ? (fixer(ctx) ?? (finding.action ? stepsForAction(ctx, finding.action) : null)) : stepsForAction(ctx, finding.action!);
  // The components a fix connects were chosen by the rules, not read from the system: its new connections are guesses until confirmed.
  return plan ? { ...plan, steps: markGuess(plan.steps) } : null;
}
