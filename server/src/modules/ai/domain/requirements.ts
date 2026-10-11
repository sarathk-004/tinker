import { STATUS_LABEL, evaluateRequirements, renderRequirements, summariseChecks, type Requirement, type RequirementCheck, type RequirementFix } from '@tinker/shared';
import type { DiagramDoc } from '../../diagrams/domain/index.ts';
import { buildAliases, markGuess, type PlanStep } from './plan.ts';
import { typeOfNode } from './system-model.ts';

/**
 * Tinker and requirements. The judging is the shared `evaluateRequirements` (the same function the advisor and the review use), so tinker
 * never disagrees with the panel. Here it is turned into: a prompt section for the model, a plain-words report, and a proposal to add what is missing.
 */
export const evalNodes = (doc: DiagramDoc) => doc.graph.nodes.map((n) => ({ id: n.id, name: n.name, kind: n.kind, technology: n.technology ?? null, icon: typeof n.metadata['icon'] === 'string' ? (n.metadata['icon'] as string) : null }));
export const evalEdges = (doc: DiagramDoc) => doc.graph.edges.map((e) => ({ id: e.id, source: e.sourceNodeId, target: e.targetNodeId }));

export function checkRequirements(doc: DiagramDoc, requirements: readonly Requirement[]): RequirementCheck[] {
  return evaluateRequirements(evalNodes(doc), evalEdges(doc), requirements);
}

/** The requirements and how the drawing stands against them, as text for a prompt (empty when there are none). */
export function requirementsForPrompt(doc: DiagramDoc, requirements: readonly Requirement[]): string {
  if (requirements.length === 0) return '';
  const name = (id: string) => doc.graph.nodes.find((n) => n.id === id)?.name;
  return renderRequirements(requirements, checkRequirements(doc, requirements), name);
}

/** Questions about the requirements themselves ("do we meet our requirements?", "which requirements are not met?"). */
export const asksAboutRequirements = (text: string): boolean => /\b(?:requirements?|nfrs?|non.?functional|functional (?:needs|requirements?)|sla|slo)\b/i.test(text) && !/^(?:add|create|new|write|put|remove|delete)\b/i.test(text.trim());

const BULLET = '•';

/** A plain report: per kind, each requirement with how it stands, then what to do next. */
export function reportRequirements(doc: DiagramDoc, requirements: readonly Requirement[]): string {
  if (requirements.length === 0) return 'There are no requirements for this diagram yet. Add them in the Requirements tab (what the system must do, and how well), and I will check the design against them.';
  const checks = checkRequirements(doc, requirements);
  const byId = new Map(checks.map((c) => [c.requirementId, c]));
  const counts = summariseChecks(checks);
  const lines: string[] = [];
  const section = (title: string, list: Requirement[]) => {
    if (list.length === 0) return;
    lines.push(`${title}:`);
    for (const r of list) {
      const c = byId.get(r.id)!;
      lines.push(`${BULLET} ${r.title}${r.target ? ` (${r.target})` : ''}: ${STATUS_LABEL[c.status]}. ${c.summary}`);
    }
  };
  section('Functional', requirements.filter((r) => r.kind === 'FUNCTIONAL'));
  section('Non-functional', requirements.filter((r) => r.kind === 'NON_FUNCTIONAL'));
  const open = counts.GAP + counts.AT_RISK;
  const head = open === 0 ? `All ${requirements.length} requirement${requirements.length === 1 ? '' : 's'} look met or cannot be judged from the drawing.` : `${open} of ${requirements.length} need attention (${counts.GAP} not covered, ${counts.AT_RISK} at risk).`;
  const fixable = checks.some((c) => c.fixes.length > 0);
  return [head, ...lines, fixable ? 'Say "meet the requirements" and I will propose the components that are missing.' : ''].filter(Boolean).join('\n');
}

export interface FixProposal {
  question: string;
  steps: PlanStep[];
}

const MAX_NEW_COMPONENTS = 5;

/** The components that would address the open requirements, as a plan (add each, then connect it) for the person to accept or decline. */
export function proposeRequirementFixes(doc: DiagramDoc, requirements: readonly Requirement[]): FixProposal | null {
  const checks = checkRequirements(doc, requirements);
  const titleOf = new Map(requirements.map((r) => [r.id, r.title]));
  const merged = new Map<string, { fix: RequirementFix; for: string[]; callers: Set<string>; callees: Set<string> }>();
  for (const c of checks) {
    if (c.status !== 'GAP' && c.status !== 'AT_RISK') continue;
    for (const f of c.fixes) {
      const key = f.component.name;
      const have = merged.get(key) ?? { fix: f, for: [], callers: new Set<string>(), callees: new Set<string>() };
      have.for.push(titleOf.get(c.requirementId) ?? 'a requirement');
      f.callers.forEach((id) => have.callers.add(id));
      f.callees.forEach((id) => have.callees.add(id));
      merged.set(key, have);
    }
  }
  const chosen = [...merged.values()].slice(0, MAX_NEW_COMPONENTS);
  if (chosen.length === 0) return null;

  const aliases = buildAliases(doc);
  const steps: PlanStep[] = [];
  const reader = doc.graph.nodes.find((n) => typeOfNode(n) === 'worker');
  let extra = chosen.length;
  chosen.forEach((item, i) => {
    const as = `new${i + 1}`;
    steps.push({ type: 'ADD_NODE', as, name: item.fix.component.name, kind: item.fix.component.kind, technology: item.fix.component.technology });
    for (const id of [...item.callers].slice(0, 4)) {
      const from = aliases.nodeToAlias.get(id);
      if (from) steps.push({ type: 'CONNECT', source: from, target: as, relationship: item.fix.relationship });
    }
    for (const id of [...item.callees].slice(0, 4)) {
      const to = aliases.nodeToAlias.get(id);
      if (to) steps.push({ type: 'CONNECT', source: as, target: to, relationship: item.fix.relationship });
    }
    // A queue or topic nobody reads is a problem of its own: it comes with its reader (an existing worker, or a new one).
    if (item.fix.companion) {
      if (reader) steps.push({ type: 'CONNECT', source: as, target: aliases.nodeToAlias.get(reader.id)!, relationship: 'delivers events' });
      else {
        const consumer = `new${++extra}`;
        steps.push({ type: 'ADD_NODE', as: consumer, name: item.fix.companion.name, kind: item.fix.companion.kind, technology: item.fix.companion.technology }, { type: 'CONNECT', source: as, target: consumer, relationship: 'delivers events' });
      }
    }
  });
  const list = chosen.map((c) => `${c.fix.component.name} (for ${[...new Set(c.for)].slice(0, 2).map((t) => `"${t}"`).join(' and ')})`).join(', ');
  return { question: `Your requirements point to gaps. I would add: ${list}, and connect ${chosen.length === 1 ? 'it' : 'them'} in the usual places. Add ${chosen.length === 1 ? 'it' : 'them'}?`, steps: markGuess(steps) };
}
