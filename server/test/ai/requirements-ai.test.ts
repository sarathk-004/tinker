import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProvider } from '../../src/modules/ai/providers/fake.ts';
import { ProviderError } from '../../src/modules/ai/providers/types.ts';
import { parseCommand } from '../../src/modules/ai/application/parser.ts';
import { buildPrompt } from '../../src/modules/ai/application/prompt.ts';
import { proposeRequirementFixes, reportRequirements, requirementsForPrompt } from '../../src/modules/ai/domain/requirements.ts';
import { SYSTEM_INSTRUCTION } from '../../src/modules/ai/application/prompt.ts';
import { badConnections, proposeConnectionFixes, reviewForPrompt } from '../../src/modules/ai/domain/connection-fixes.ts';
import { aiCmd, call, cmd, createDiagramFor, startHarness, type Harness } from '../support/harness.ts';
import { mkDoc } from './helpers.ts';
import type { Requirement } from '@tinker/shared';

let n = 1;
const req = (over: Partial<Requirement> & Pick<Requirement, 'kind' | 'title'>): Requirement => ({
  id: `00000000-0000-4000-8000-${String(900 + n++).padStart(12, '0')}`,
  category: null,
  detail: null,
  target: null,
  priority: 'MUST',
  nodeIds: [],
  edgeIds: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

const DOC = () => mkDoc([['Web App', 'CLIENT'], ['Orders Service'], ['Orders DB', 'DATABASE', 'PostgreSQL']], [['Web App', 'Orders Service'], ['Orders Service', 'Orders DB']]);
const REQS = [
  req({ kind: 'FUNCTIONAL', title: 'Customers can pay by card' }),
  req({ kind: 'NON_FUNCTIONAL', category: 'PERFORMANCE', title: 'Pages load fast', target: 'under 200 ms' }),
  req({ kind: 'NON_FUNCTIONAL', category: 'OBSERVABILITY', title: 'We know when it breaks' }),
];

describe('tinker knows the requirements', () => {
  it('the prompt carries them, with how the drawing stands', () => {
    const text = requirementsForPrompt(DOC(), REQS);
    expect(text).toContain('Functional requirements:');
    expect(text).toContain('Non-functional requirements:');
    expect(text).toContain('Customers can pay by card');
    expect(text).toContain('Not covered');
    const prompt = buildPrompt(DOC(), [], 'add a queue', text);
    expect(prompt.ok && prompt.content).toContain('<requirements>');
    const none = buildPrompt(DOC(), [], 'add a queue');
    expect(none.ok && none.content).not.toContain('<requirements>');
  });

  it('reports on them in plain words, functional apart from non-functional', () => {
    const report = reportRequirements(DOC(), REQS);
    expect(report).toMatch(/3 of 3 need attention/);
    expect(report.indexOf('Functional:')).toBeLessThan(report.indexOf('Non-functional:'));
    expect(report).toContain('meet the requirements');
    expect(reportRequirements(DOC(), [])).toContain('Requirements tab');
  });

  it('proposes the missing components, each connected, for the person to accept', () => {
    const proposal = proposeRequirementFixes(DOC(), REQS)!;
    const added = proposal.steps.filter((s) => s.type === 'ADD_NODE').map((s) => s.name);
    expect(added).toEqual(expect.arrayContaining(['Payment Service', 'Cache', 'Monitoring']));
    expect(proposal.steps.filter((s) => s.type === 'CONNECT').length).toBeGreaterThanOrEqual(3);
    expect(proposal.question).toMatch(/Add them\?$/);
    expect(proposeRequirementFixes(DOC(), [])).toBeNull();
  });

  it('understands the requests in words', () => {
    const ctx = { requirements: REQS };
    expect(parseCommand(DOC(), 'meet the requirements', ctx).kind).toBe('propose');
    expect(parseCommand(DOC(), 'Please satisfy my requirements', ctx).kind).toBe('propose');
    expect(parseCommand(DOC(), 'fix the gaps', ctx).kind).toBe('propose');
    expect(parseCommand(DOC(), 'check the requirements', ctx)).toMatchObject({ kind: 'clarify' });
    expect(parseCommand(DOC(), 'do we meet the requirements?', ctx)).toMatchObject({ kind: 'clarify' });
    expect(parseCommand(DOC(), 'which requirements are not met', ctx)).toMatchObject({ kind: 'clarify' });
    const empty = parseCommand(DOC(), 'meet the requirements');
    expect(empty).toMatchObject({ kind: 'clarify' });
  });
});

describe('fixing connections and single requirements', () => {
  const BAD = () =>
    mkDoc(
      [['Web Client', 'CLIENT'], ['CloudFront CDN', 'GATEWAY', 'Amazon CloudFront'], ['Route 53 DNS', 'GATEWAY', 'Amazon Route 53'], ['Network Load Balancer', 'GATEWAY', 'Elastic Load Balancing'], ['Payment Service'], ['Redis', 'CACHE']],
      [['Web Client', 'CloudFront CDN'], ['CloudFront CDN', 'Route 53 DNS'], ['Route 53 DNS', 'Network Load Balancer'], ['Network Load Balancer', 'Payment Service'], ['Network Load Balancer', 'Redis']],
    );

  it('finds the wrong connections, and puts them in the review the model reads', () => {
    expect(badConnections(BAD()).map((b) => `${b.from.name} > ${b.to.name}:${b.level}`)).toEqual(['CloudFront CDN > Route 53 DNS:wrong', 'Network Load Balancer > Redis:wrong']);
    const review = reviewForPrompt(BAD());
    expect(review).toContain('WRONG');
    expect(review).toContain('e2 (n2 -> n3)');
    expect(reviewForPrompt(mkDoc([['Web Client', 'CLIENT']]))).toContain('not connected to anything');
    expect(reviewForPrompt(mkDoc([['Web Client', 'CLIENT'], ['Gateway', 'GATEWAY', 'API Gateway']], [['Web Client', 'Gateway']]))).toBe('');
  });

  it('"fix the connections" proposes removing the wrong ones and reconnecting what they left loose', () => {
    const proposal = proposeConnectionFixes(BAD())!;
    expect(proposal.steps.filter((s) => s.type === 'DISCONNECT')).toHaveLength(2);
    expect(proposal.question).toMatch(/Do that\?$/);
    for (const text of ['fix the connections', 'Please fix the wrong connections', 'clean up the wiring', 'remove the wrong connections']) {
      expect(parseCommand(BAD(), text).kind, text).toBe('propose');
    }
    expect(parseCommand(DOC(), 'fix the connections')).toMatchObject({ kind: 'clarify' }); // nothing is wrong: it says so
    expect(proposeConnectionFixes(DOC())).toBeNull();
  });

  it('a dragged requirement ("Meet the requirement ...") proposes just that one', () => {
    const ctx = { requirements: REQS };
    const r = parseCommand(DOC(), 'Meet the requirement "Customers can pay by card"', ctx);
    expect(r.kind).toBe('propose');
    if (r.kind === 'propose') {
      expect(r.steps.filter((s) => s.type === 'ADD_NODE').map((s) => s.name)).toEqual(['Payment Service']);
      expect(r.question).toContain('Payment Service');
    }
    expect(parseCommand(DOC(), 'Meet the requirement "No such thing"', ctx)).toMatchObject({ kind: 'clarify' });
  });

  it('the model is told to decide and act, not to ask how to design', () => {
    expect(SYSTEM_INSTRUCTION).toContain('A design choice is not ambiguity');
    expect(SYSTEM_INSTRUCTION).toContain('Never answer such a request with an open question');
    expect(SYSTEM_INSTRUCTION).toContain('<review>');
    expect(SYSTEM_INSTRUCTION).not.toContain('"make it better"');
  });
});

describe('through the API', () => {
  let h: Harness;
  const provider = createFakeProvider([{ error: new ProviderError('unavailable', 'the model must not be needed') }]);
  beforeAll(async () => {
    h = await startHarness({ aiProvider: provider });
  });
  afterAll(() => h.close());

  it('check, then meet the requirements: the report, the proposal, and "yes" adds exactly that', async () => {
    const u = await h.newUser('req-ai');
    const { diagram } = await createDiagramFor(h, u, 'Shop');
    const id = diagram.diagramId;
    let version = 1;
    let client = '';
    let orders = '';
    for (const [name, kind, technology] of [['Web App', 'CLIENT'], ['Orders Service', 'SERVICE'], ['Orders DB', 'DATABASE', 'PostgreSQL']] as const) {
      const r = await cmd(id, u, h, version, { type: 'ADD_NODE', node: { name, kind, ...(technology ? { technology } : {}) } });
      version = r.body.version;
      const nodes = r.body.graph.nodes as Array<{ id: string; name: string }>;
      if (name === 'Web App') client = nodes.at(-1)!.id;
      if (name === 'Orders Service') orders = nodes.at(-1)!.id;
    }
    for (const [s, t] of [[client, orders]] as const) version = (await cmd(id, u, h, version, { type: 'CONNECT', sourceNodeId: s, targetNodeId: t })).body.version;
    await call(h, u, 'POST', `/v1/diagrams/${id}/requirements`, { kind: 'NON_FUNCTIONAL', category: 'OBSERVABILITY', title: 'We know when it breaks' });
    await call(h, u, 'POST', `/v1/diagrams/${id}/requirements`, { kind: 'FUNCTIONAL', title: 'Customers can sign in' });

    const report = await aiCmd(h, u, id, version, 'check the requirements');
    expect(report.body).toMatchObject({ status: 'CLARIFICATION', source: 'PARSER' });
    expect(report.body.question).toContain('We know when it breaks');

    const proposal = await aiCmd(h, u, id, version, 'meet the requirements');
    expect(proposal.body.status).toBe('CLARIFICATION');
    expect(proposal.body.options).toEqual(['Yes, add it', 'No, leave it as it is']);
    expect(proposal.body.question).toContain('Monitoring');

    const yes = await aiCmd(h, u, id, version, 'yes', { conversationId: proposal.body.conversationId });
    expect(yes.body.status).toBe('APPLIED');
    const names = (yes.body.diagram.graph.nodes as Array<{ name: string }>).map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(['Monitoring', 'Authentication']));
    expect(provider.calls).toHaveLength(0);

    // asking again: those two are now covered
    const again = await aiCmd(h, u, id, yes.body.diagram.version, 'check the requirements');
    expect(again.body.question).toMatch(/Looks met/);
  });

  it('a question about the requirements is answered from the same checks when there is no model', async () => {
    const u = await h.newUser('req-ask');
    const { diagram } = await createDiagramFor(h, u, 'Ask');
    await call(h, u, 'POST', `/v1/diagrams/${diagram.diagramId}/requirements`, { kind: 'NON_FUNCTIONAL', category: 'SECURITY', title: 'Only signed-in people get in' });
    const res = await call(h, u, 'POST', `/v1/diagrams/${diagram.diagramId}/ai/ask`, { question: 'Do we meet our requirements?' });
    expect(res.status).toBe(200);
    expect(res.body.answer).toContain('Only signed-in people get in');
    expect(res.body.source).toBe('ANALYZER');
  });
});
