/**
 * Which model a task needs. Decided by a program from the request itself (never by a model): short, concrete requests go to the small model;
 * long ones, ones with several parts, ones that ask for judgement (improve, review, compare, why), and large diagrams go to the large model.
 * If only one model is configured the choice makes no difference.
 */
export type Tier = 'small' | 'large';
export type TaskKind = 'change' | 'ask';

const JUDGEMENT = /\b(?:improve|better|redesign|restructur\w*|refactor|optimi[sz]\w*|scal\w+|bottleneck|trade-?offs?|compare|versus|\bvs\b|why|should we|recommend\w*|best (?:way|practice)|review|audit|migrat\w+|resilien\w+|reliab\w+|secur\w+|properly|requirements?|decisions?|architecture|flow)\b/i;
const MULTI_PART = /(?:\band then\b|\bthen\b|;|\balso\b|\bas well as\b|\bafter that\b)/i;

export function chooseTier(kind: TaskKind, text: string, nodeCount: number): Tier {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  if (nodeCount > 25) return 'large';
  if (words > (kind === 'ask' ? 40 : 28)) return 'large';
  if (JUDGEMENT.test(text)) return 'large';
  if (kind === 'change' && MULTI_PART.test(text)) return 'large';
  return 'small';
}
