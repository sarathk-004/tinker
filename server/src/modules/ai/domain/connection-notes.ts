import { archTypeOf, judgeConnection, type GraphNode } from '@tinker/shared';
import type { DiagramDoc } from '../../diagrams/domain/index.ts';

const typeOf = (n: GraphNode) => archTypeOf({ name: n.name, kind: n.kind, technology: n.technology, icon: typeof n.metadata['icon'] === 'string' ? (n.metadata['icon'] as string) : null });

/**
 * Plain-words warnings about the connections a change ADDED that the architecture model calls wrong or unusual (the person asked for them,
 * or a model suggested them, so they are kept, but said out loud with the reason). At most three are listed.
 */
export function unusualConnections(before: DiagramDoc, after: DiagramDoc): string[] {
  const had = new Set(before.graph.edges.map((e) => e.id));
  const byId = new Map(after.graph.nodes.map((n) => [n.id, n]));
  const notes: string[] = [];
  for (const e of after.graph.edges) {
    if (had.has(e.id)) continue;
    const a = byId.get(e.sourceNodeId);
    const b = byId.get(e.targetNodeId);
    if (!a || !b) continue;
    const j = judgeConnection(typeOf(a), typeOf(b));
    if (j.level === 'ok') continue;
    notes.push(`${a.name} to ${b.name} is ${j.level === 'wrong' ? 'not normal' : 'unusual'}: ${j.reason ?? ''}${j.instead ? ` ${j.instead}` : ''}`.trim());
  }
  return notes.slice(0, 3);
}
