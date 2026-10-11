import { TYPE_LABEL, archTypeOf, edgeAcceptedOf, edgeBasisOf, judgeConnection, type ArchType, type GraphNode } from '@tinker/shared';
import type { DiagramDoc } from '../../diagrams/domain/index.ts';
import { suggestWiringFor } from './wiring.ts';

/**
 * The system as tinker understands it: what every component IS (its architecture type), who sends to it, who it sends to, and what is
 * wrong or missing around it. Computed by a program from the diagram and the architecture table, so it is always consistent; the model
 * is only given these facts to word, and questions that are about connections are answered from them without the model.
 */
export const typeOfNode = (n: GraphNode): ArchType =>
  archTypeOf({ name: n.name, kind: n.kind, technology: n.technology, icon: typeof n.metadata['icon'] === 'string' ? (n.metadata['icon'] as string) : null });

const MESSAGING: ArchType[] = ['queue', 'topic', 'stream'];
const ALL_TYPES = (Object.keys(TYPE_LABEL) as ArchType[]).filter((t) => t !== 'other');
const label = (t: ArchType) => TYPE_LABEL[t];
const cap = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;
const join = (names: string[]) => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

export interface SystemProblem {
  nodeIds: string[];
  text: string;
}

function links(doc: DiagramDoc) {
  const byId = new Map(doc.graph.nodes.map((n) => [n.id, n]));
  const into = new Map<string, GraphNode[]>();
  const out = new Map<string, GraphNode[]>();
  for (const e of doc.graph.edges) {
    const a = byId.get(e.sourceNodeId);
    const b = byId.get(e.targetNodeId);
    if (!a || !b) continue;
    out.set(a.id, [...(out.get(a.id) ?? []), b]);
    into.set(b.id, [...(into.get(b.id) ?? []), a]);
  }
  return { byId, into, out };
}

/** Things that are missing or cannot work, by what the components are (not just by whether they have arrows). */
export function systemProblems(doc: DiagramDoc): SystemProblem[] {
  const { into, out } = links(doc);
  const problems: SystemProblem[] = [];
  for (const n of doc.graph.nodes) {
    const t = typeOfNode(n);
    const ins = into.get(n.id) ?? [];
    const outs = out.get(n.id) ?? [];
    if (MESSAGING.includes(t) && ins.length === 0) {
      problems.push({ nodeIds: [n.id], text: `${n.name} (${label(t).replace(/^an? /, 'a ')}) has nothing sending messages to it, so it stays empty. A service or API gateway has to put messages into it.` });
    } else if (MESSAGING.includes(t) && outs.length === 0) {
      problems.push({ nodeIds: [n.id], text: `${n.name} receives messages but nothing reads them, so they pile up. A worker or service has to consume them.` });
    }
    if (t === 'worker' && ins.length === 0) problems.push({ nodeIds: [n.id], text: `${n.name} is a background worker but nothing hands it work (a queue or a service should).` });
  }
  return problems;
}

/** What each component is and how it is connected, one line each, for the model's facts. */
export function describeSystem(doc: DiagramDoc, aliasOf: (id: string) => string): string {
  const { into, out } = links(doc);
  const names = (list: GraphNode[] | undefined) => (list && list.length > 0 ? list.map((n) => aliasOf(n.id)).join(',') : 'none');
  const lines = doc.graph.nodes.map((n) => `${aliasOf(n.id)} is ${label(typeOfNode(n))}: receives from [${names(into.get(n.id))}], sends to [${names(out.get(n.id))}]`);
  for (const p of systemProblems(doc)) lines.push(`PROBLEM: ${p.text}`);
  const guessed = doc.graph.edges.filter((e) => edgeBasisOf(e.metadata) === 'GUESS');
  if (guessed.length > 0) lines.push(`UNVERIFIED connections (suggested by rules or AI from what the components are, not read from the real system; do not state them as facts about the system): ${guessed.map((e) => `${aliasOf(e.sourceNodeId)}->${aliasOf(e.targetNodeId)}`).join(', ')}`);
  return lines.join('\n');
}

const ASKS_CONNECTIONS =
  /\b(?:connected? to|connect(?:s|ed)? with|connections? (?:of|for)|feeds?|fed by|feeding|(?:get|gets|getting|receive|receives|receiving|take|takes) (?:its |the |any )?(?:data|requests?|messages?|input|events?|work)|(?:data|requests?|messages?|input|events?) (?:come|comes|coming|flow|flows|arrive|arrives) (?:from|in|into)|coming from|comes? from|who (?:sends?|calls?|uses?|writes?|reads?|talks?)|what (?:sends?|calls?|uses?|writes?|reads?|talks?)|directly|where does .* go|where do .* go|goes? next|sends? to)\b/i;

export const asksAboutConnections = (text: string): boolean => ASKS_CONNECTIONS.test(text) && !/^(?:add|create|connect|remove|delete|disconnect|rename|put|insert|move)\b/i.test(text.trim());

export interface ConnectionAnswer {
  text: string;
  nodeIds: string[];
}

/** For a question about how a component is (or should be) connected: the true current picture, what is normal, and what is wrong. */
export function answerAboutConnections(doc: DiagramDoc, question: string, focusNodeIds: readonly string[]): ConnectionAnswer | null {
  if (!asksAboutConnections(question) || focusNodeIds.length === 0 || focusNodeIds.length > 2) return null;
  const { byId, into, out } = links(doc);
  const parts: string[] = [];
  const shown = new Set<string>();
  for (const id of focusNodeIds) {
    const n = byId.get(id);
    if (!n) continue;
    const t = typeOfNode(n);
    const ins = into.get(id) ?? [];
    const outs = out.get(id) ?? [];
    shown.add(id);
    const lines: string[] = [`${n.name} is ${label(t)}.`];
    lines.push(ins.length > 0 ? `Right now ${join(ins.map((x) => x.name))} send${ins.length === 1 ? 's' : ''} to it.` : 'Right now nothing sends to it.');
    lines.push(outs.length > 0 ? `It sends to ${join(outs.map((x) => x.name))}.` : 'It does not send to anything.');
    if (MESSAGING.includes(t) && ins.length === 0) lines.push(`${cap(label(t).replace(/^an? /, ''))}s cannot get data on their own: something has to put messages into them.`);

    const linked = new Set([...ins, ...outs].map((x) => x.id));
    const others = doc.graph.nodes.filter((x) => x.id !== id && !linked.has(x.id));
    const senders = others.filter((x) => judgeConnection(typeOfNode(x), t).level === 'ok');
    const receivers = others.filter((x) => judgeConnection(t, typeOfNode(x)).level === 'ok');
    if (senders.length > 0) lines.push(`Components here that can normally send to it: ${join(senders.slice(0, 5).map((x) => x.name))}.`);
    else if (ins.length === 0 && t !== 'client') {
      const kinds = ALL_TYPES.filter((f) => judgeConnection(f, t).level === 'ok').slice(0, 5).map((f) => label(f).replace(/^an? /, ''));
      if (kinds.length > 0) lines.push(`Nothing in this diagram can normally send to it. It is normally fed by ${join(kinds)}.`);
    }
    if (receivers.length > 0 && outs.length === 0) lines.push(`It would normally deliver to: ${join(receivers.slice(0, 5).map((x) => x.name))}.`);

    for (const e of doc.graph.edges) {
      if (e.sourceNodeId !== id && e.targetNodeId !== id) continue;
      const a = byId.get(e.sourceNodeId);
      const b = byId.get(e.targetNodeId);
      if (!a || !b || edgeAcceptedOf(e.metadata)) continue;
      const j = judgeConnection(typeOfNode(a), typeOfNode(b));
      if (j.level === 'wrong') lines.push(`The connection from ${a.name} to ${b.name} looks wrong: ${j.reason}${j.instead ? ` ${j.instead}` : ''}`);
    }
    const mine = suggestWiringFor(doc, id);
    if (mine.edges.length > 0) {
      const name = (x: string) => byId.get(x)?.name ?? '';
      lines.push(`The usual way to connect it here: ${join(mine.edges.slice(0, 4).map((e) => `${name(e.source)} to ${name(e.target)}`))}. Ask me to "connect ${n.name} properly" and I will.`);
      for (const e of mine.edges) (shown.add(e.source), shown.add(e.target));
    }
    parts.push(lines.join(' '));
  }
  return parts.length === 0 ? null : { text: parts.join('\n\n'), nodeIds: [...shown] };
}
