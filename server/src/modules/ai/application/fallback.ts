import type { Requirement } from '@tinker/shared';
import type { DiagramDoc } from '../../diagrams/domain/index.ts';
import { findingsFor } from '../domain/advisor-facts.ts';
import { checkPlan } from '../domain/plan-check.ts';
import type { PlanStep } from '../domain/plan.ts';
import { bestEffortPlan } from './parser.ts';

export type Resolved =
  | { kind: 'plan'; source: 'PARSER' | 'AI'; steps: PlanStep[]; note?: string }
  | { kind: 'clarify'; source: 'PARSER' | 'AI'; question: string; options: string[] }
  | { kind: 'propose'; source: 'PARSER' | 'AI'; question: string; steps: PlanStep[] };

/**
 * When the model cannot answer (down, slow, unusable output): never a dead end. The rules do what they can on their own (remove wrong
 * connections, connect what is loose, meet the requirements), proposed for confirmation; when they have nothing, the person gets the
 * things tinker can do right now as buttons.
 */
export function fallbackFor(doc: DiagramDoc, text: string, requirements: readonly Requirement[]): Resolved {
  const plan = bestEffortPlan(doc, requirements);
  if (plan) return { kind: 'propose', source: 'PARSER', question: `The AI could not answer just now, so I used the architecture rules instead. ${plan.question}`, steps: plan.steps };

  const options = findingsFor(doc, requirements)
    .map((f) => f.prompt ?? '')
    .filter((p) => p.length > 0 && p.length <= 120 && !p.startsWith('Fix this issue'))
    .slice(0, 3);
  if (doc.graph.nodes.length >= 2) options.push('Connect the components logically');
  if (requirements.length > 0) options.push('Check the requirements');
  return {
    kind: 'clarify',
    source: 'PARSER',
    question:
      options.length > 0
        ? `The AI could not answer just now, and I cannot tell what to change from the words alone ("${text.slice(0, 60)}"). These I can do right away; pick one, or say it as a command such as "connect Orders to Billing".`
        : `The AI could not answer just now. Try a command such as "add a cache between Orders and the database", or try again in a moment.`,
    options: options.slice(0, 5),
  };
}

/**
 * What a model's plan is held to before anyone sees it: connections the rules call wrong are taken out, and a plan that would create a new
 * serious problem is asked about instead of applied.
 */
export function guardModelResult(doc: DiagramDoc, result: Resolved, requirements: readonly Requirement[]): Resolved {
  if (result.kind === 'clarify') return result;
  const check = checkPlan(doc, result.steps, requirements);
  if (!check.runnable) return result; // the service reports exactly why it cannot be played
  const left = check.dropped.length === 0 ? '' : ` I left out ${check.dropped.length === 1 ? 'a connection that is' : `${check.dropped.length} connections that are`} not normal (${check.dropped[0]}).`;
  // Taking a step out of a plan that also removes or rewires things can leave the diagram half-changed (a connection removed, its replacement dropped): ask instead.
  if (check.dropped.length > 0 && result.kind === 'plan' && result.steps.some((x) => x.type === 'DISCONNECT' || x.type === 'REMOVE_NODE' || x.type === 'INSERT_BETWEEN')) {
    return { kind: 'clarify', source: result.source, question: `Part of that plan connects things in a way that is not normal (${check.dropped[0]}), and the rest removes or rewires connections, so doing only part of it could leave the diagram half-changed. Tell me what you want to achieve and I will find a plan that works as a whole.`, options: [] };
  }
  if (check.steps.length === 0) return { kind: 'clarify', source: result.source, question: `That would only make connections that are not normal.${left} Tell me what you want to achieve and I will find another way.`, options: [] };
  if (result.kind === 'propose') return { ...result, question: `${result.question}${left}`.trim(), steps: check.steps };
  if (check.introduced.length > 0) {
    const f = check.introduced[0]!;
    return { kind: 'propose', source: result.source, question: `That would create a problem: ${f.title}. ${f.why}${left} Do it anyway?`, steps: check.steps };
  }
  return { ...result, steps: check.steps, ...(left ? { note: `${result.note ?? ''}${left}`.trim() } : {}) };
}
