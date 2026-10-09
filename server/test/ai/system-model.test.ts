import { describe, expect, it } from 'vitest';
import type { DiagramDoc } from '../../src/modules/diagrams/domain/index.ts';
import { answerAboutConnections, asksAboutConnections, describeSystem, systemProblems } from '../../src/modules/ai/domain/system-model.ts';
import { analyzeQuestion } from '../../src/modules/ai/application/advice.ts';

type N = [string, string, string?];
function mk(nodes: N[], edges: Array<[string, string]> = []): DiagramDoc {
  const id = (name: string) => `id-${name}`;
  return {
    graph: {
      nodes: nodes.map(([name, kind, technology]) => ({ id: id(name), name, kind, technology: technology ?? null, description: null, group: null, metadata: {} })),
      edges: edges.map(([a, b], i) => ({ id: `ed-${i}`, sourceNodeId: id(a), targetNodeId: id(b), relationship: null, protocol: null, metadata: {} })),
    },
    presentation: { nodes: {}, edges: {} },
  } as unknown as DiagramDoc;
}

// The diagram from the screenshot: an SQS queue nothing feeds, delivering to Payment Service, which publishes to another queue.
const doc = () =>
  mk(
    [['API Gateway', 'GATEWAY', 'Amazon API Gateway'], ['Network Load Balancer', 'GATEWAY', 'Elastic Load Balancing'], ['Payment Service', 'SERVICE'], ['Amazon SQS', 'QUEUE', 'Amazon SQS'], ['Payment Queue', 'QUEUE', 'Amazon SQS']],
    [['API Gateway', 'Network Load Balancer'], ['Network Load Balancer', 'Payment Service'], ['Amazon SQS', 'Payment Service'], ['Payment Service', 'Payment Queue']],
  );

describe('the system model', () => {
  it('finds a queue that nothing feeds and a queue that nothing reads', () => {
    const p = systemProblems(doc()).map((x) => x.text);
    expect(p.some((t) => t.startsWith('Amazon SQS') && /nothing sending messages/.test(t))).toBe(true);
    expect(p.some((t) => t.startsWith('Payment Queue') && /nothing reads/.test(t))).toBe(true);
  });

  it('describes what every component is and who it is connected to', () => {
    const text = describeSystem(doc(), (id) => id.replace('id-', ''));
    expect(text).toContain('Amazon SQS is a queue: receives from [none], sends to [Payment Service]');
    expect(text).toContain('PROBLEM:');
  });

  it('recognises questions about connections, and not commands', () => {
    expect(asksAboutConnections('What should Amazon SQS be connected to ?')).toBe(true);
    expect(asksAboutConnections('Can Amazon SQS directly get the data?')).toBe(true);
    expect(asksAboutConnections('where does the queue get its data')).toBe(true);
    expect(asksAboutConnections('connect Amazon SQS to Payment Service')).toBe(false);
  });

  it('answers "what should Amazon SQS be connected to" from the diagram: nothing feeds it, and who normally could', () => {
    const d = doc();
    const q = 'What should Amazon SQS be connected to ?';
    const a = answerAboutConnections(d, q, analyzeQuestion(d, q).focusNodeIds)!;
    expect(a.text).toContain('Right now nothing sends to it.');
    expect(a.text).toContain('It sends to Payment Service.');
    expect(a.text).toMatch(/cannot get data on their own/);
    expect(a.text).toMatch(/normally send to it: .*API Gateway/);
    expect(a.text).not.toMatch(/receives messages from Amazon SQS/);
  });

  it('says a wrong connection around the component is wrong, with the reason', () => {
    const d = mk([['Network Load Balancer', 'GATEWAY', 'Elastic Load Balancing'], ['Amazon SQS', 'QUEUE', 'Amazon SQS']], [['Network Load Balancer', 'Amazon SQS']]);
    const q = 'what feeds Amazon SQS';
    const a = answerAboutConnections(d, q, analyzeQuestion(d, q).focusNodeIds)!;
    expect(a.text).toMatch(/Network Load Balancer to Amazon SQS looks wrong/);
  });

  it('stays out of questions that are not about connections', () => {
    const d = doc();
    const q = 'what happens if Payment Service goes down';
    expect(answerAboutConnections(d, q, analyzeQuestion(d, q).focusNodeIds)).toBeNull();
  });
});
