import type { DiagramDoc } from '../diagrams/domain/index.ts';
import { MAX_PROPOSED_STEPS, buildAliases, type PlanStep } from '../ai/domain/plan.ts';
import { detectSystem } from './repo-detect.ts';
import type { RepoSnapshot } from './repo-reader.ts';

export interface RepoPlan {
  question: string;
  steps: PlanStep[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const list = (xs: string[]) => (xs.length <= 5 ? xs.join(', ') : `${xs.slice(0, 5).join(', ')} and ${xs.length - 5} more`);

/**
 * The system design of a repository as a plan to confirm. Components come from what the files say exists; connections come ONLY from what
 * the files say is connected (Compose, Kubernetes, a service's own dependencies), each one stored with the file that shows it. Nothing is
 * inferred from what the components are: components no file connects are drawn unconnected, and said so.
 */
export function planFromRepo(doc: DiagramDoc, snap: RepoSnapshot): RepoPlan | null {
  const { components, edges, unconnected, reachable, readFiles } = detectSystem(snap);
  if (components.length === 0) return null;

  const aliases = buildAliases(doc);
  const existing = new Map(doc.graph.nodes.map((n) => [norm(n.name), n]));
  const steps: PlanStep[] = [];
  const added: string[] = [];
  const reused: string[] = [];
  const aliasOf = new Map<string, string>(); // component key -> alias (an existing node's, or the new one's)
  const existingId = new Map<string, string>(); // component key -> existing node id
  let k = 0;
  for (const c of components) {
    const same = existing.get(norm(c.name));
    if (same) {
      aliasOf.set(c.key, aliases.nodeToAlias.get(same.id)!);
      existingId.set(c.key, same.id);
      reused.push(same.name);
      continue;
    }
    const as = `new${++k}`;
    aliasOf.set(c.key, as);
    steps.push({ type: 'ADD_NODE', as, name: c.name, kind: c.kind, ...(c.technology ? { technology: c.technology } : {}), evidence: c.evidence.slice(0, 200) });
    added.push(c.name);
  }

  const linked = new Set(doc.graph.edges.map((e) => `${e.sourceNodeId}|${e.targetNodeId}`));
  let drawn = 0;
  for (const e of edges) {
    if (steps.length >= MAX_PROPOSED_STEPS) break;
    const a = existingId.get(e.from);
    const b = existingId.get(e.to);
    if (a && b && linked.has(`${a}|${b}`)) continue;
    steps.push({ type: 'CONNECT', source: aliasOf.get(e.from)!, target: aliasOf.get(e.to)!, basis: 'CODE', evidence: e.evidence.slice(0, 200) });
    drawn++;
  }
  if (steps.length === 0) return null;

  const parts: string[] = [`I read ${snap.owner}/${snap.repo}${snap.language ? ` (${snap.language})` : ''}: ${readFiles.length} file${readFiles.length === 1 ? '' : 's'}, and found ${components.length} component${components.length === 1 ? '' : 's'} of its system.`];
  if (added.length > 0) parts.push(`I would add ${list(added)}.`);
  if (reused.length > 0) parts.push(`${list(reused)} ${reused.length === 1 ? 'is' : 'are'} already in your diagram, so I would reuse ${reused.length === 1 ? 'it' : 'them'}.`);
  parts.push(
    drawn > 0
      ? `I would draw ${drawn} connection${drawn === 1 ? '' : 's'}, only those the files show (Compose, Kubernetes, or a service's own dependencies); each one keeps the file it came from.`
      : 'No file I read shows how these are connected, so I would draw none.',
  );
  if (unconnected.length > 0) parts.push(`Not connected, because no file shows what they connect to: ${list(unconnected)}. I will not guess; connect them yourself, or ask me to "connect the components logically" and I will suggest connections, drawn dashed as guesses until you confirm them.`);
  if (reachable.length > 0) parts.push(`${list(reachable.map((r) => `${r.from} (${r.count} services)`))} ${reachable.length === 1 ? 'is' : 'are'} given the addresses of several services at once by a shared ConfigMap. That shows what they can reach, not what they call, so I did not draw those.`);
  if (snap.truncated) parts.push('The repository is large, so I only saw part of its file list.');
  parts.push('I did not read the source code itself.');
  return { question: `${parts.join(' ')} Do that?`, steps };
}
