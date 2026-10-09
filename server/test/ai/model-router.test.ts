import { describe, expect, it } from 'vitest';
import { chooseTier } from '../../src/modules/ai/application/router.ts';
import { runProvider } from '../../src/modules/ai/application/provider-call.ts';
import { createRoutedProvider } from '../../src/modules/ai/providers/router.ts';
import { createFakeProvider } from '../../src/modules/ai/providers/fake.ts';
import { ProviderError } from '../../src/modules/ai/providers/types.ts';

const request = { systemInstruction: 's', content: 'c', responseSchema: {} };

describe('choosing a model for a task', () => {
  it.each(['add a cache', 'rename Orders to Billing', 'connect Orders to Billing', 'what is Orders connected to'])('"%s" is simple', (t) => {
    expect(chooseTier('change', t, 8)).toBe('small');
  });
  it.each([
    'improve the flow',
    'connect it properly to fix the flow, add components if required',
    'add a cache and then connect it to the database',
    'why is the payment path slow',
    'review this against our requirements',
  ])('"%s" needs the large model', (t) => {
    expect(chooseTier('change', t, 8)).toBe('large');
  });
  it('a big diagram or a long request goes to the large model', () => {
    expect(chooseTier('change', 'add a cache', 40)).toBe('large');
    expect(chooseTier('change', Array(40).fill('word').join(' '), 5)).toBe('large');
  });
});

describe('the routed provider', () => {
  it('sends small tasks to the small model and large tasks to the large one', async () => {
    const small = createFakeProvider([{ output: { from: 'small' } }]);
    const large = createFakeProvider([{ output: { from: 'large' } }]);
    const p = createRoutedProvider({ small, large });
    expect((await p.interpret({ ...request, tier: 'small' }, { signal: new AbortController().signal })).output).toEqual({ from: 'small' });
    expect((await p.interpret({ ...request, tier: 'large' }, { signal: new AbortController().signal })).output).toEqual({ from: 'large' });
  });

  it('falls back to the other model when the chosen one is down', async () => {
    const small = createFakeProvider([{ error: new ProviderError('unavailable', 'down') }]);
    const large = createFakeProvider([{ output: { ok: true } }]);
    const seen: string[] = [];
    const p = createRoutedProvider({ small, large, onFallback: (i) => seen.push(`${i.kind}`) });
    expect((await p.interpret({ ...request, tier: 'small' }, { signal: new AbortController().signal })).output).toEqual({ ok: true });
    expect(seen).toEqual(['unavailable']);
  });

  it('does not fall back when the request itself was stopped', async () => {
    const c = new AbortController();
    c.abort();
    const small = createFakeProvider([{ error: new ProviderError('timeout', 'late') }]);
    const large = createFakeProvider([{ output: {} }]);
    await expect(createRoutedProvider({ small, large }).interpret({ ...request, tier: 'small' }, { signal: c.signal })).rejects.toMatchObject({ kind: 'timeout' });
    expect(large.calls).toHaveLength(0);
  });

  it('an unusable answer from the small model is retried on the large one', async () => {
    const small = createFakeProvider([{ output: { bad: true } }]);
    const large = createFakeProvider([{ output: { good: true } }]);
    const value = await runProvider({
      provider: createRoutedProvider({ small, large }),
      request: { ...request, tier: 'small' },
      deadlineMs: 10_000,
      parse: (o) => {
        if (!(o as { good?: boolean }).good) throw new ProviderError('bad_output', 'no');
        return 'done';
      },
    });
    expect(value).toBe('done');
    expect(small.calls).toHaveLength(1);
    expect(large.calls).toHaveLength(1);
  });
});
