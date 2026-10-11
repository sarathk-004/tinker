/**
 * Where a connection comes from. A diagram drawn by a person is what they say it is, but a diagram of a system that exists (read from a
 * repository) or auto-completed by tinker's rules is only as good as its evidence. Every connection carries its basis, so the picture never
 * presents a guess as a fact:
 *   USER   drawn, typed or confirmed by a person (the default; nothing is stored)
 *   CODE   read from the system itself: a Compose `depends_on`, an environment variable pointing at another service, a Kubernetes
 *          manifest, the dependencies of that service's own manifest. `evidence` says which.
 *   GUESS  suggested by tinker's rules or its AI from what the components are, not from how they are wired. Drawn dashed until confirmed.
 */
export const EDGE_BASES = ['USER', 'CODE', 'GUESS'] as const;
export type EdgeBasis = (typeof EDGE_BASES)[number];
export const MAX_EVIDENCE_CHARS = 200;

export function edgeBasisOf(metadata: Record<string, unknown> | undefined): EdgeBasis {
  const basis = metadata?.['basis'];
  return basis === 'CODE' || basis === 'GUESS' ? basis : 'USER';
}

export function edgeEvidenceOf(metadata: Record<string, unknown> | undefined): string | undefined {
  const evidence = metadata?.['evidence'];
  return typeof evidence === 'string' && evidence.length > 0 ? evidence : undefined;
}

/**
 * A person can keep a connection the architecture rules call unusual or wrong ("this is how our system really works"). It is stored as
 * `accepted` on the connection, and the advisor and tinker stop raising it. The rules are advice, never a veto.
 */
export const edgeAcceptedOf = (metadata: Record<string, unknown> | undefined): boolean => metadata?.['accepted'] === true;

/** The metadata to store on a connection for a basis (nothing for USER). */
export function provenanceMetadata(basis: EdgeBasis, evidence?: string): Record<string, string> {
  if (basis === 'USER') return {};
  return { basis, ...(evidence ? { evidence: evidence.slice(0, MAX_EVIDENCE_CHARS) } : {}) };
}
