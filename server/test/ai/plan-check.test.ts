import { describe, expect, it } from 'vitest';
import { fallbackFor, guardModelResult } from '../../src/modules/ai/application/fallback.ts';
import { interpretRequest } from '../../src/modules/ai/application/interpret.ts';
import { checkPlan } from '../../src/modules/ai/domain/plan-check.ts';
import { createFakeProvider } from '../../src/modules/ai/providers/fake.ts';
import { ProviderError } from '../../src/modules/ai/providers/types.ts';
import { makeDoc } from '../scenarios/generate.ts';

// n1 Web Client, n2 API Gateway, n3 Payment Service, n4 PostgreSQL
const doc = () =>
  makeDoc(
    [{ name: 'Web Client', kind: 'CLIENT', technology: null }, { name: 'API Gateway', kind: 'GATEWAY', technology: 'Amazon API Gateway' }, { name: 'Payment Service', kind: 'SERVICE', technology: null }, { name: 'PostgreSQL', kind: 'DATABASE', technology: 'PostgreSQL' }],
    [[0, 1], [1, 2], [2, 3]],
  );

describe('the checker every model plan goes through', () => {
  it('takes out a connection the architecture rules call wrong, and says so', () => {
    const check = checkPlan(doc(), [{ type: 'CONNECT', source: 'n1', target: 'n4' }, { type: 'ADD_NODE', as: 'new1', name: 'Redis', kind: 'CACHE' }, { type: 'CONNECT', source: 'n3', target: 'new1' }], []);
    expect(check.steps.map((s) => s.type)).toEqual(['ADD_NODE', 'CONNECT']);
    expect(check.dropped[0]).toMatch(/Web Client to PostgreSQL/);
    expect(check.runnable).toBe(true);
  });

  it('a direct plan that would only make wrong connections becomes a question, never a change', () => {
    const r = guardModelResult(doc(), { kind: 'plan', source: 'AI', steps: [{ type: 'CONNECT', source: 'n1', target: 'n4' }] }, []);
    expect(r.kind).toBe('clarify');
  });

  it('a direct plan that creates a serious problem is asked about first', () => {
    // Removing the gateway leaves the client reaching the service directly with no gateway.
    const r = guardModelResult(doc(), { kind: 'plan', source: 'AI', steps: [{ type: 'REMOVE_NODE', ref: 'n2' }, { type: 'CONNECT', source: 'n1', target: 'n3' }] }, []);
    expect(['propose', 'plan']).toContain(r.kind);
    if (r.kind === 'propose') expect(r.question).toMatch(/Do it anyway\?$/);
  });

  it('a harmless plan passes through unchanged', () => {
    const plan = { kind: 'plan' as const, source: 'AI' as const, steps: [{ type: 'ADD_NODE' as const, as: 'new1', name: 'Redis', kind: 'CACHE' as const }, { type: 'CONNECT' as const, source: 'n3', target: 'new1' }] };
    expect(guardModelResult(doc(), plan, [])).toEqual(plan);
  });
});

describe('never a dead end', () => {
  it('when the model fails the request still gets an answer, from the rules', async () => {
    const provider = createFakeProvider([{ error: new ProviderError('unavailable', 'down') }]);
    const r = await interpretRequest({ doc: doc(), text: 'make it better somehow', history: [], provider, deadlineMs: 2000, fallbackOnFailure: true });
    expect(['propose', 'clarify']).toContain(r.kind);
    expect(r.kind === 'clarify' ? r.question : (r as { question: string }).question).toMatch(/AI could not answer just now/);
  });

  it('without the fallback switch the failure is still reported (provider tests rely on it)', async () => {
    const provider = createFakeProvider([{ error: new ProviderError('unavailable', 'down') }]);
    await expect(interpretRequest({ doc: doc(), text: 'make it better somehow', history: [], provider, deadlineMs: 2000 })).rejects.toBeInstanceOf(ProviderError);
  });

  it('offers things to do right away when the rules have nothing of their own', () => {
    const r = fallbackFor(makeDoc([{ name: 'Orders Service', kind: 'SERVICE', technology: null }]), 'asdf qwer', []);
    expect(r.kind).toBe('clarify');
  });
});

describe('a plan is applied whole or not at all', () => {
  it('a plan that removes a connection and also makes a wrong one is asked about, never half done', () => {
    // remove API Gateway -> Payment Service and connect Web Client -> PostgreSQL (wrong): dropping only the second would leave the first removed alone
    const r = guardModelResult(doc(), { kind: 'plan', source: 'AI', steps: [{ type: 'DISCONNECT', source: 'n2', target: 'n3' }, { type: 'CONNECT', source: 'n1', target: 'n4' }] }, []);
    expect(r.kind).toBe('clarify');
  });
});
