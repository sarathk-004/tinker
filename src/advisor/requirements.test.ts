import { describe, expect, it } from 'vitest';
import { evaluateRequirements, type Requirement } from '../contracts';
import { readinessScore, requirementFindings, toFixAction } from './rules';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const nodes = [
  { id: id(1), name: 'Web App', kind: 'CLIENT' },
  { id: id(2), name: 'Orders Service', kind: 'SERVICE' },
  { id: id(3), name: 'Orders DB', kind: 'DATABASE', technology: 'PostgreSQL' },
];
const edges = [
  { id: id(11), source: id(1), target: id(2) },
  { id: id(12), source: id(2), target: id(3) },
];
const req = (n: number, over: Partial<Requirement>): Requirement => ({
  id: id(100 + n),
  kind: 'NON_FUNCTIONAL',
  category: 'OBSERVABILITY',
  title: 'We know when it breaks',
  detail: null,
  target: null,
  priority: 'MUST',
  nodeIds: [],
  edgeIds: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

describe('requirements in the review', () => {
  it('each requirement the drawing does not support becomes a finding, by priority, with a fix that can be applied', () => {
    const reqs = [req(1, {}), req(2, { kind: 'FUNCTIONAL', category: null, title: 'Customers can pay by card', priority: 'SHOULD' }), req(3, { category: 'COST', title: 'Stay cheap', priority: 'COULD' })];
    const checks = evaluateRequirements(nodes, edges, reqs);
    const findings = requirementFindings(reqs, checks);
    expect(findings.map((f) => [f.title, f.severity, f.category])).toEqual([
      ['Observability requirement not covered: We know when it breaks', 'high', 'Requirements'],
      ['Functional requirement not covered: Customers can pay by card', 'medium', 'Requirements'], // cost cannot be judged: no finding
    ]);
    const fix = findings[0]!.action!;
    expect(fix).toMatchObject({ type: 'addWired', component: { label: 'Monitoring' }, callers: [id(2)] });
  });

  it('a met requirement is silent, a target is shown, and ids stay the same while nothing changes', () => {
    const met = req(4, { kind: 'FUNCTIONAL', category: null, title: 'Place orders', nodeIds: [id(2)] });
    const risky = req(5, { category: 'PERFORMANCE', title: 'Fast pages', target: 'under 200 ms' });
    const checks = evaluateRequirements(nodes, edges, [met, risky]);
    const a = requirementFindings([met, risky], checks);
    expect(a).toHaveLength(1);
    expect(a[0]!.title).toContain('(under 200 ms)');
    expect(requirementFindings([met, risky], checks)[0]!.id).toBe(a[0]!.id);
  });

  it('they lower the readiness score like any other finding', () => {
    const reqs = [req(6, {})];
    const findings = requirementFindings(reqs, evaluateRequirements(nodes, edges, reqs));
    expect(readinessScore(findings, nodes.length)).toBeLessThan(readinessScore([], nodes.length));
  });

  it('a fix becomes the same one-click action wherever it comes from', () => {
    const [check] = evaluateRequirements(nodes, edges, [req(7, {})]);
    expect(toFixAction(check!.fixes[0]!)).toMatchObject({ type: 'addWired', relationship: 'sends metrics and logs' });
  });
});
