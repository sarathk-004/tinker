import type { Finding } from './rules';

/** The request that asks tinker to fix a finding: its own, or (for the general review rules) the finding in words. */
export function findingPrompt(f: Finding): string {
  return f.prompt ?? `Fix this issue in the diagram: ${f.title}. ${f.why} ${f.fix}`.replace(/\s+/g, ' ').trim();
}
