// The advisor's rules live in @tinker/shared so the server's AI uses exactly the same review.
export { SEVERITY_LABEL, readinessScore, reviewDiagram, toFixAction } from '@tinker/shared';
export type { Category, ComponentSpec, Finding, FixAction, Severity } from '@tinker/shared';
