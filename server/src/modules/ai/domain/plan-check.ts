import { archTypeOf, judgeConnection, type Finding, type Requirement } from '@tinker/shared';
import { randomUUID } from 'node:crypto';
import type { DiagramDoc } from '../../diagrams/domain/index.ts';
import { findingsFor } from './advisor-facts.ts';
import { buildAliases, executePlan, inferNodeKind, type PlanStep } from './plan.ts';
import { typeOfNode } from './system-model.ts';

/**
 * The checker every plan a model proposes goes through before anyone sees it. It plays the plan on a copy of the diagram and asks the
 * advisor what it thinks of the result: a connection the architecture rules call wrong is taken out of the plan, and a plan that would
 * still leave a new serious problem is not applied on its own. The model can add options; it can never make the diagram worse unnoticed.
 */
export interface PlanCheck {
  /** The plan without the steps that had to go. */
  steps: PlanStep[];
  /** Connections left out, in words. */
  dropped: string[];
  /** Serious findings the plan would create that the diagram does not have now. */
  introduced: Finding[];
  /** Findings the plan would fix. */
  resolved: Finding[];
  /** False when the plan cannot be played at all. */
  runnable: boolean;
}

const SERIOUS = new Set(['critical', 'high']);

/** The type a step's component will have: an existing component by alias, or a component the plan adds. */
function typeOfRef(doc: DiagramDoc, aliases: ReturnType<typeof buildAliases>, added: Map<string, PlanStep>, ref: string | undefined) {
  if (!ref) return null;
  const id = aliases.aliasToNode.get(ref);
  const existing = id ? doc.graph.nodes.find((n) => n.id === id) : undefined;
  if (existing) return { type: typeOfNode(existing), name: existing.name };
  const step = added.get(ref);
  if (!step?.name) return null;
  const inferred = inferNodeKind(step.name);
  return { type: archTypeOf({ name: step.name, kind: step.kind ?? inferred.kind, technology: step.technology ?? inferred.technology ?? null, icon: null }), name: step.name };
}

/**
 * Is this the same problem as before? A finding's title can change when the diagram does ("a single point of failure for 4 components"
 * becomes "for 3"), so findings about specific connections or requirements match by title, and all others by the components they are about.
 */
const GLOBAL_RULES = new Set(['no-authentication', 'no-observability', 'no-edge-protection', 'no-gateway']);
export function sameFinding(a: Finding, b: Finding): boolean {
  if (a.rule !== b.rule) return false;
  if (a.rule === 'connection' || a.rule === 'requirement') return a.title === b.title;
  if (GLOBAL_RULES.has(a.rule)) return true;
  const subject = (f: Finding) => (f.rule === 'circular-dependency' || f.rule === 'long-synchronous-chain' ? f.nodeIds : f.nodeIds.slice(0, 1));
  const other = new Set(subject(b));
  return subject(a).some((id) => other.has(id));
}

export function checkPlan(doc: DiagramDoc, steps: readonly PlanStep[], requirements: readonly Requirement[]): PlanCheck {
  const aliases = buildAliases(doc);
  const added = new Map(steps.filter((s) => s.type === 'ADD_NODE' && s.as).map((s) => [s.as!, s] as const));

  // 1. Connections the architecture rules call wrong never go in.
  const dropped: string[] = [];
  const kept = steps.filter((s) => {
    if (s.type !== 'CONNECT') return true;
    const from = typeOfRef(doc, aliases, added, s.source);
    const to = typeOfRef(doc, aliases, added, s.target);
    if (!from || !to) return true;
    const j = judgeConnection(from.type, to.type);
    if (j.level !== 'wrong') return true;
    dropped.push(`${from.name} to ${to.name}: ${j.reason ?? 'not a normal connection'}`);
    return false;
  });

  // 2. Play the rest on a copy and compare the advisor's findings before and after.
  const outcome = executePlan(doc, kept, aliases, randomUUID);
  if (!outcome.ok) return { steps: kept, dropped, introduced: [], resolved: [], runnable: false };
  const before = findingsFor(doc, requirements);
  const after = findingsFor(outcome.doc, requirements);
  return {
    steps: kept,
    dropped,
    introduced: after.filter((f) => SERIOUS.has(f.severity) && !before.some((b) => sameFinding(b, f))),
    resolved: before.filter((b) => !after.some((f) => sameFinding(b, f))),
    runnable: true,
  };
}
