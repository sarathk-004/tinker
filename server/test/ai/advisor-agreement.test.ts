import { describe, expect, it } from 'vitest';
import { reviewDiagram } from '@tinker/shared';
import type { DiagramDoc } from '../../src/modules/diagrams/domain/index.ts';
import { answerFromAdvisor, asksAboutAdvisor, findingsFor, findingsForPrompt, reconcileWithAdvisor } from '../../src/modules/ai/domain/advisor-facts.ts';
import { buildAdvicePrompt, analyzeQuestion } from '../../src/modules/ai/application/advice.ts';

const doc = (): DiagramDoc =>
  ({
    graph: {
      nodes: [
        { id: 'a', name: 'Web Client', kind: 'CLIENT', technology: null, description: null, group: null, metadata: {} },
        { id: 'b', name: 'Amazon CloudFront', kind: 'GATEWAY', technology: 'Amazon CloudFront', description: null, group: null, metadata: {} },
        { id: 'c', name: 'Payment Service', kind: 'SERVICE', technology: null, description: null, group: null, metadata: {} },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'a', targetNodeId: 'b', relationship: null, protocol: null, metadata: {} },
        { id: 'e2', sourceNodeId: 'b', targetNodeId: 'c', relationship: null, protocol: null, metadata: {} },
      ],
    },
    presentation: { nodes: {}, edges: {} },
  }) as unknown as DiagramDoc;

describe('the AI uses the advisor findings', () => {
  it('computes exactly what the advisor panel shows', () => {
    const d = doc();
    expect(findingsFor(d, []).map((f) => f.id)).toEqual(reviewDiagram(d.graph, []).map((f) => f.id));
    expect(findingsFor(d, []).length).toBeGreaterThan(0);
  });

  it('answers "what did the advisor suggest" from the findings, not from a model', () => {
    const d = doc();
    const f = findingsFor(d, []);
    const a = answerFromAdvisor(f, 'What did the advisor suggest?')!;
    expect(a.text).toContain(f[0]!.title);
    expect(a.nodeIds.length).toBeGreaterThan(0);
    expect(asksAboutAdvisor('what are the issues with my design')).toBe(true);
    expect(answerFromAdvisor(f, 'what happens if Payment Service goes down')).toBeNull();
  });

  it('puts the findings in front of the model as facts it must not contradict', () => {
    const d = doc();
    const f = findingsFor(d, []);
    expect(findingsForPrompt(f)).toContain(f[0]!.title);
    const prompt = buildAdvicePrompt(d, analyzeQuestion(d, 'is this ok'), [], 'is this ok', '', findingsForPrompt(f));
    expect(prompt.ok && prompt.content).toContain('<advisor>');
  });

  it('a model answer that says everything is fine gets the advisor findings added', () => {
    const f = findingsFor(doc(), []).filter((x) => x.severity !== 'low');
    expect(f.length).toBeGreaterThan(0);
    expect(reconcileWithAdvisor('The design looks good and there are no problems.', f)).toMatch(/the advisor does flag/);
    expect(reconcileWithAdvisor('Payment Service depends on CloudFront.', f)).toBe('Payment Service depends on CloudFront.');
    expect(reconcileWithAdvisor('There are no problems.', [])).toBe('There are no problems.');
  });
});

describe('advisor findings can be applied without a model', () => {
  it('every finding with a one-click fix carries a request the command parser understands', async () => {
    const { parseCommand } = await import('../../src/modules/ai/application/parser.ts');
    const d = doc();
    const withActions = findingsFor(d, []).filter((f) => f.action && f.action.type !== 'disconnect');
    expect(withActions.length).toBeGreaterThan(0);
    for (const f of withActions) {
      expect(f.prompt, f.rule).toBeTruthy();
      const r = parseCommand(d, f.prompt!);
      expect(['steps', 'propose'], `${f.rule}: "${f.prompt}" -> ${r.kind}`).toContain(r.kind);
    }
  });

  it('"nothing checks who is calling" becomes a proposal to add sign-in and connect the gateway', async () => {
    const { parseCommand } = await import('../../src/modules/ai/application/parser.ts');
    const d = doc();
    const f = findingsFor(d, []).find((x) => x.rule === 'no-authentication')!;
    const r = parseCommand(d, f.prompt!);
    expect(r.kind).toBe('propose');
  });
});

describe('a worker drawn with the queue shape', () => {
  it('is a worker, so "nothing reads from the queue" is not raised about it, and the queue findings carry a request that works', async () => {
    const { parseCommand } = await import('../../src/modules/ai/application/parser.ts');
    const d = {
      graph: {
        nodes: [
          { id: 'q', name: 'Amazon SQS', kind: 'QUEUE', technology: 'Amazon SQS', description: null, group: null, metadata: {} },
          { id: 'w', name: 'Queue Worker', kind: 'QUEUE', technology: 'Worker Service', description: null, group: null, metadata: {} },
          { id: 's', name: 'Payment Service', kind: 'SERVICE', technology: null, description: null, group: null, metadata: {} },
        ],
        edges: [{ id: 'e', sourceNodeId: 'q', targetNodeId: 'w', relationship: null, protocol: null, metadata: {} }],
      },
      presentation: { nodes: {}, edges: {} },
    } as unknown as DiagramDoc;
    const f = findingsFor(d, []);
    expect(f.some((x) => x.rule === 'queue-without-consumer' && /Queue Worker/.test(x.title))).toBe(false);
    const orphan = f.find((x) => x.rule === 'queue-without-producer')!;
    const fix = parseCommand(d, orphan.prompt!);
    expect(fix.kind).toBe('propose');
    expect(fix.kind === 'propose' && fix.steps).toEqual([{ type: 'CONNECT', source: 'n3', target: 'n1', relationship: 'publishes events', basis: 'GUESS' }]);
  });
});
