import type { GraphNode } from '@tinker/shared';
import type { DiagramDoc } from '../diagrams/domain/index.ts';
import { suggestWiring } from '../ai/domain/wiring.ts';
import { MAX_PROPOSED_STEPS, buildAliases, type PlanStep } from '../ai/domain/plan.ts';
import { detectSystem } from './repo-detect.ts';
import type { RepoSnapshot } from './repo-reader.ts';

export interface RepoPlan {
  question: string;
  steps: PlanStep[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const list = (xs: string[]) => (xs.length <= 4 ? xs.join(', ') : `${xs.slice(0, 4).join(', ')} and ${xs.length - 4} more`);

/**
 * The system design of a repository as a plan to confirm: the components found in it are added (those the diagram already has are
 * reused), and connected the way the architecture rules say such components connect. null when nothing recognisable was found.
 */
export function planFromRepo(doc: DiagramDoc, snap: RepoSnapshot): RepoPlan | null {
  const { components } = detectSystem(snap);
  if (components.length === 0) return null;

  const aliases = buildAliases(doc);
  const existing = new Map(doc.graph.nodes.map((n) => [norm(n.name), n]));
  const steps: PlanStep[] = [];
  const added: string[] = [];
  const reused: string[] = [];
  const idByComp = new Map<string, string>(); // component key -> node id (existing) or temporary id (new)
  const newNodes: GraphNode[] = [];
  let k = 0;
  for (const c of components) {
    const same = existing.get(norm(c.name));
    if (same) {
      idByComp.set(c.key, same.id);
      reused.push(same.name);
      continue;
    }
    const as = `new${++k}`;
    idByComp.set(c.key, as);
    newNodes.push({ id: as, name: c.name, kind: c.kind, technology: c.technology ?? null, description: null, group: null, metadata: {} } as unknown as GraphNode);
    steps.push({ type: 'ADD_NODE', as, name: c.name, kind: c.kind, ...(c.technology ? { technology: c.technology } : {}) });
    added.push(c.name);
  }

  // Connect them with the same rules as "connect the components logically", over the diagram as it would be.
  const combined: DiagramDoc = { graph: { ...doc.graph, nodes: [...doc.graph.nodes, ...newNodes] }, presentation: doc.presentation };
  const wiring = suggestWiring(combined);
  const touchesNew = new Set(newNodes.map((n) => n.id));
  const toAlias = (id: string) => (touchesNew.has(id) ? id : aliases.nodeToAlias.get(id)!);
  const edges = wiring.edges.filter((e) => touchesNew.has(e.source) || touchesNew.has(e.target)).slice(0, MAX_PROPOSED_STEPS - steps.length);
  for (const e of edges) steps.push({ type: 'CONNECT', source: toAlias(e.source), target: toAlias(e.target), relationship: e.relationship });

  if (steps.length === 0) return null;
  const parts: string[] = [`I read ${snap.owner}/${snap.repo}${snap.language ? ` (${snap.language})` : ''} and found ${components.length} component${components.length === 1 ? '' : 's'} of its system.`];
  if (added.length > 0) parts.push(`I would add ${list(added)} and ${edges.length} connection${edges.length === 1 ? '' : 's'}.`);
  if (reused.length > 0) parts.push(`${list(reused)} ${reused.length === 1 ? 'is' : 'are'} already in your diagram, so I would reuse ${reused.length === 1 ? 'it' : 'them'}.`);
  const assumed = components.filter((c) => c.evidence === 'assumed').map((c) => c.name);
  if (assumed.length > 0) parts.push(`I assumed ${list(assumed)}: ${assumed.includes('API Gateway') ? 'with several services, clients should come in through one front door' : 'every system has users'}.`);
  parts.push('This comes from the dependency, Docker and infrastructure files, not from reading the code, so check the result.');
  if (snap.truncated) parts.push('The repository is large, so I only saw part of its file list.');
  parts.push(...wiring.notes);
  return { question: `${parts.join(' ')} Do that?`, steps };
}
