import { archTypeOf, edgeAcceptedOf, judgeConnection, type GraphNode } from '@tinker/shared';
import type { DiagramDoc } from '../../diagrams/domain/index.ts';
import { buildAliases, type PlanStep } from './plan.ts';
import { systemProblems } from './system-model.ts';
import { suggestWiring } from './wiring.ts';

const typeOf = (n: GraphNode) => archTypeOf({ name: n.name, kind: n.kind, technology: n.technology, icon: typeof n.metadata['icon'] === 'string' ? (n.metadata['icon'] as string) : null });

export interface BadConnection {
  edgeId: string;
  from: GraphNode;
  to: GraphNode;
  level: 'wrong' | 'discouraged';
  reason: string;
  instead?: string | undefined;
}

/** Every connection in the diagram that the architecture model calls wrong or unusual. */
export function badConnections(doc: DiagramDoc): BadConnection[] {
  const byId = new Map(doc.graph.nodes.map((n) => [n.id, n]));
  const out: BadConnection[] = [];
  for (const e of doc.graph.edges) {
    const from = byId.get(e.sourceNodeId);
    const to = byId.get(e.targetNodeId);
    if (!from || !to || edgeAcceptedOf(e.metadata)) continue; // a connection the person kept is not raised again
    const j = judgeConnection(typeOf(from), typeOf(to));
    if (j.level !== 'ok') out.push({ edgeId: e.id, from, to, level: j.level, reason: j.reason ?? 'This is not how these components normally connect.', instead: j.instead });
  }
  return out;
}

/** What a review of the diagram found, in alias terms, for the model to act on: wrong connections and components that are not connected. */
export function reviewForPrompt(doc: DiagramDoc): string {
  const aliases = buildAliases(doc);
  const lines: string[] = [];
  for (const b of badConnections(doc)) {
    lines.push(`- ${aliases.edgeToAlias.get(b.edgeId)} (${aliases.nodeToAlias.get(b.from.id)} -> ${aliases.nodeToAlias.get(b.to.id)}) is ${b.level === 'wrong' ? 'WRONG' : 'unusual'}: ${b.reason}${b.instead ? ` ${b.instead}` : ''}`);
  }
  for (const p of systemProblems(doc)) lines.push(`- ${p.text}`);
  const touched = new Set(doc.graph.edges.flatMap((e) => [e.sourceNodeId, e.targetNodeId]));
  const loose = doc.graph.nodes.filter((n) => !touched.has(n.id));
  if (loose.length > 0) lines.push(`- not connected to anything: ${loose.map((n) => aliases.nodeToAlias.get(n.id)).join(', ')}`);
  return lines.length === 0 ? '' : `Review of the current diagram (computed by a program, always correct):\n${lines.join('\n')}`;
}

export interface ConnectionFixProposal {
  question: string;
  steps: PlanStep[];
}

const MAX_REMOVALS = 8;
const MAX_ADDITIONS = 16;

/**
 * "Fix the connections": remove the wrong ones, and connect what they left loose the usual way. A plan to be confirmed (it removes things).
 * Unusual (discouraged) connections are left alone: they are possible, only worth a look.
 */
export function proposeConnectionFixes(doc: DiagramDoc): ConnectionFixProposal | null {
  const wrong = badConnections(doc).filter((b) => b.level === 'wrong').slice(0, MAX_REMOVALS);
  if (wrong.length === 0) return null;
  const aliases = buildAliases(doc);
  const gone = new Set(wrong.map((b) => b.edgeId));
  const after: DiagramDoc = { graph: { ...doc.graph, edges: doc.graph.edges.filter((e) => !gone.has(e.id)) }, presentation: doc.presentation };
  const affected = new Set(wrong.flatMap((b) => [b.from.id, b.to.id]));
  const additions = suggestWiring(after).edges.filter((e) => affected.has(e.source) || affected.has(e.target)).slice(0, MAX_ADDITIONS);

  const steps: PlanStep[] = [
    ...wrong.map((b): PlanStep => ({ type: 'DISCONNECT', edge: aliases.edgeToAlias.get(b.edgeId)! })),
    ...additions.map((e): PlanStep => ({ type: 'CONNECT', source: aliases.nodeToAlias.get(e.source)!, target: aliases.nodeToAlias.get(e.target)!, relationship: e.relationship, basis: 'GUESS' })),
  ];
  const removed = wrong.slice(0, 3).map((b) => `${b.from.name} to ${b.to.name}`).join(', ') + (wrong.length > 3 ? ` and ${wrong.length - 3} more` : '');
  const byId = new Map(doc.graph.nodes.map((n) => [n.id, n.name]));
  const added = additions.slice(0, 3).map((e) => `${byId.get(e.source)} to ${byId.get(e.target)}`).join(', ');
  const why = wrong[0]!.reason;
  return {
    question: `${wrong.length === 1 ? 'One connection is' : `${wrong.length} connections are`} wrong: ${removed}. ${why} I would remove ${wrong.length === 1 ? 'it' : 'them'}${added ? ` and connect ${added}${additions.length > 3 ? ' and more' : ''} the usual way` : ''}. Do that?`,
    steps,
  };
}
