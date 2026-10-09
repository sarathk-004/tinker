import { SEVERITY_LABEL, reviewDiagram, type Finding, type Requirement } from '@tinker/shared';
import type { DiagramDoc } from '../../diagrams/domain/index.ts';

/**
 * The advisor's findings, computed by the same function the advisor panel uses (`reviewDiagram` in @tinker/shared). Everything the AI says
 * about problems and suggestions is based on these, so the AI and the advisor can never disagree.
 */
export const findingsFor = (doc: DiagramDoc, requirements: readonly Requirement[]): Finding[] => reviewDiagram(doc.graph, requirements);

const MAX_IN_PROMPT = 12;

/** For the model: what the advisor shows, as facts it must not contradict. Empty when the advisor has nothing to say. */
export function findingsForPrompt(findings: readonly Finding[]): string {
  if (findings.length === 0) return 'The advisor has no findings for this diagram.';
  const lines = findings.slice(0, MAX_IN_PROMPT).map((f) => `- [${SEVERITY_LABEL[f.severity]}] ${f.title}. ${f.why} Suggested: ${f.fix}`);
  if (findings.length > MAX_IN_PROMPT) lines.push(`- and ${findings.length - MAX_IN_PROMPT} more`);
  return `The advisor panel currently shows these ${findings.length} findings (computed by a program, always correct; never contradict them, never say the design has no problems while they stand):\n${lines.join('\n')}`;
}

/** "What did the advisor suggest?", "any issues?", "what is wrong with my design?" */
export const asksAboutAdvisor = (text: string): boolean =>
  /\b(?:advisor|advisors?'?s?|advice|suggest(?:ed|s|ion|ions)?|recommend(?:ed|s|ation|ations)?|findings?|issues?|problems?|weak(?:ness|nesses)?|risks?|what(?:'s| is) wrong|review(?:ed)?)\b/i.test(text) && !/^(?:add|create|connect|remove|delete|disconnect|rename|put|insert|move|fix|apply)\b/i.test(text.trim());

/** The advisor's findings in words, for a question about them. null when the question is not about them. */
export function answerFromAdvisor(findings: readonly Finding[], question: string): { text: string; nodeIds: string[] } | null {
  if (!asksAboutAdvisor(question)) return null;
  // A question that names a component or asks about something else in detail is left to the explanation; this answers the general ones.
  if (/\b(?:if|goes? down|fails?|breaks?|latency|cost)\b/i.test(question)) return null;
  if (findings.length === 0) return { text: 'The advisor has no findings for this diagram right now.', nodeIds: [] };
  const top = findings.slice(0, 5);
  const lines = top.map((f, i) => `${i + 1}. ${f.title} (${SEVERITY_LABEL[f.severity].toLowerCase()}): ${f.why} ${f.fix}`);
  const more = findings.length > top.length ? `\n…and ${findings.length - top.length} more in the advisor tab.` : '';
  return {
    text: `The advisor shows ${findings.length} finding${findings.length === 1 ? '' : 's'}. The most important:\n${lines.join('\n')}${more}\nDrag any of them onto tinker, or press Ask tinker on it, and I will fix it.`,
    nodeIds: [...new Set(top.flatMap((f) => f.nodeIds))],
  };
}

const ALL_CLEAR = /\b(?:no (?:issues?|problems?|concerns?|risks?|weak(?:ness(?:es)?)?)|nothing (?:is )?wrong|looks? (?:good|fine|great|solid)|well[- ]designed|is fine|no changes (?:are )?needed)\b/i;

/** A model answer must not say everything is fine while the advisor shows serious findings: the findings are added to it. */
export function reconcileWithAdvisor(answer: string, findings: readonly Finding[]): string {
  const serious = findings.filter((f) => f.severity === 'critical' || f.severity === 'high' || f.severity === 'medium');
  if (serious.length === 0 || !ALL_CLEAR.test(answer)) return answer;
  const list = serious.slice(0, 3).map((f) => f.title).join('; ');
  return `${answer}\n\nNote: the advisor does flag ${serious.length} thing${serious.length === 1 ? '' : 's'}: ${list}.`;
}
