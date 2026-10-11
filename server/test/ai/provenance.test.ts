import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { edgeBasisOf, edgeEvidenceOf } from '@tinker/shared';
import { applyCommand } from '../../src/modules/diagrams/domain/index.ts';
import { parseCommand } from '../../src/modules/ai/application/parser.ts';
import { buildAliases, executePlan, markGuess } from '../../src/modules/ai/domain/plan.ts';
import { describeSystem } from '../../src/modules/ai/domain/system-model.ts';
import { makeDoc } from '../scenarios/generate.ts';

const doc = () => makeDoc([{ name: 'Orders Service', kind: 'SERVICE', technology: null }, { name: 'Billing Service', kind: 'SERVICE', technology: null }, { name: 'Amazon SQS', kind: 'QUEUE', technology: 'Amazon SQS' }]);
const edgesOf = (steps: Parameters<typeof executePlan>[1]) => {
  const d = doc();
  const r = executePlan(d, steps, buildAliases(d), () => randomUUID());
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.doc.graph.edges;
};

describe('where a connection comes from', () => {
  it('a connection a person names is theirs: nothing is marked', () => {
    const r = parseCommand(doc(), 'connect Orders Service to Billing Service');
    expect(r.kind).toBe('steps');
    const edges = edgesOf(r.kind === 'steps' ? r.steps : []);
    expect(edgeBasisOf(edges[0]!.metadata)).toBe('USER');
  });

  it('connections the rules choose are guesses, with the basis stored on the connection', () => {
    const r = parseCommand(doc(), 'connect the components logically');
    const steps = r.kind === 'steps' || r.kind === 'propose' ? r.steps : [];
    expect(steps.some((s) => s.type === 'CONNECT')).toBe(true);
    expect(steps.filter((s) => s.type === 'CONNECT').every((s) => s.basis === 'GUESS')).toBe(true);
    for (const e of edgesOf(steps)) expect(edgeBasisOf(e.metadata)).toBe('GUESS');
  });

  it('a connection read from the system carries what it was read from', () => {
    const edges = edgesOf([{ type: 'CONNECT', source: 'n1', target: 'n2', basis: 'CODE', evidence: 'docker-compose.yml: orders depends_on billing' }]);
    expect(edgeBasisOf(edges[0]!.metadata)).toBe('CODE');
    expect(edgeEvidenceOf(edges[0]!.metadata)).toBe('docker-compose.yml: orders depends_on billing');
  });

  it('confirming a guess makes it the person\'s own', () => {
    const d = doc();
    const planned = executePlan(d, markGuess([{ type: 'CONNECT', source: 'n1', target: 'n2' }]), buildAliases(d), () => randomUUID());
    if (!planned.ok) throw new Error('setup');
    const edge = planned.doc.graph.edges[0]!;
    expect(edgeBasisOf(edge.metadata)).toBe('GUESS');
    const confirmed = applyCommand(planned.doc, { type: 'UPDATE_EDGE', edgeId: edge.id, basis: 'USER' }, () => randomUUID());
    expect(confirmed.ok).toBe(true);
    if (confirmed.ok) expect(edgeBasisOf(confirmed.value.graph.edges[0]!.metadata)).toBe('USER');
  });

  it('the AI is told which connections are unverified', () => {
    const d = doc();
    const planned = executePlan(d, markGuess([{ type: 'CONNECT', source: 'n1', target: 'n2' }]), buildAliases(d), () => randomUUID());
    if (!planned.ok) throw new Error('setup');
    const text = describeSystem(planned.doc, (id) => planned.doc.graph.nodes.findIndex((n) => n.id === id) + 1 + '');
    expect(text).toMatch(/UNVERIFIED connections/);
    expect(text).toContain('1->2');
  });
});

describe('the rules are advice, never a veto', () => {
  const wrongDoc = () => makeDoc([{ name: 'Web Client', kind: 'CLIENT', technology: null }, { name: 'PostgreSQL', kind: 'DATABASE', technology: 'PostgreSQL' }], [[0, 1]]);

  it('a connection the person keeps is not raised again, by the advisor or by tinker', async () => {
    const { reviewDiagram, edgeAcceptedOf } = await import('@tinker/shared');
    const { badConnections } = await import('../../src/modules/ai/domain/connection-fixes.ts');
    const d = wrongDoc();
    expect(reviewDiagram(d.graph, []).some((f) => f.rule === 'connection')).toBe(true);
    expect(badConnections(d)).toHaveLength(1);
    const kept = applyCommand(d, { type: 'UPDATE_EDGE', edgeId: d.graph.edges[0]!.id, accepted: true }, () => randomUUID());
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(edgeAcceptedOf(kept.value.graph.edges[0]!.metadata)).toBe(true);
    expect(reviewDiagram(kept.value.graph, []).some((f) => f.rule === 'connection')).toBe(false);
    expect(badConnections(kept.value)).toHaveLength(0);
    // and it can be taken back
    const undone = applyCommand(kept.value, { type: 'UPDATE_EDGE', edgeId: d.graph.edges[0]!.id, accepted: false }, () => randomUUID());
    expect(undone.ok && reviewDiagram(undone.value.graph, []).some((f) => f.rule === 'connection')).toBe(true);
  });

  it('a direct service integration is unusual, not wrong', async () => {
    const { archTypeOf, judgeConnection } = await import('@tinker/shared');
    const gw = archTypeOf({ name: 'API Gateway', kind: 'GATEWAY', technology: 'Amazon API Gateway' });
    const ddb = archTypeOf({ name: 'DynamoDB', kind: 'DATABASE', technology: 'DynamoDB' });
    expect(judgeConnection(gw, ddb).level).toBe('discouraged');
    expect(judgeConnection(gw, archTypeOf({ name: 'Amazon S3', kind: 'STORAGE', technology: 'Amazon S3' })).level).toBe('discouraged');
  });
});
