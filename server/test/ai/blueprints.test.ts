import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { DiagramDoc } from '../../src/modules/diagrams/domain/index.ts';
import { BLUEPRINTS, badBlueprintLinks, blueprintFor, planBlueprint } from '../../src/modules/ai/domain/blueprints.ts';
import { parseCommand } from '../../src/modules/ai/application/parser.ts';
import { executePlan, buildAliases } from '../../src/modules/ai/domain/plan.ts';
import { reviewDiagram } from '@tinker/shared';

const empty = (): DiagramDoc => ({ graph: { nodes: [], edges: [] }, presentation: { nodes: {}, edges: {} } }) as unknown as DiagramDoc;
const existing = (): DiagramDoc =>
  ({
    graph: {
      nodes: [
        { id: 'a', name: 'Web Client', kind: 'CLIENT', technology: null, description: null, group: null, metadata: {} },
        { id: 'b', name: 'API Gateway', kind: 'GATEWAY', technology: 'Amazon API Gateway', description: null, group: null, metadata: {} },
        { id: 'c', name: 'AWS Cognito', kind: 'SERVICE', technology: 'AWS Cognito (Auth)', description: null, group: null, metadata: {} },
      ],
      edges: [{ id: 'e1', sourceNodeId: 'a', targetNodeId: 'b', relationship: 'HTTPS', protocol: null, metadata: {} }],
    },
    presentation: { nodes: {}, edges: {} },
  }) as unknown as DiagramDoc;

describe('blueprints', () => {
  it('every connection in every blueprint is normal by the architecture table', () => {
    expect(badBlueprintLinks()).toEqual([]);
  });

  it.each([
    ['build a tweet flow', 'tweet-feed'],
    ['Design a basic payments system from scratch', 'payments'],
    ['create a chat app', 'chat'],
    ['build a URL shortener system', 'url-shortener'],
    ['design an e-commerce platform', 'ecommerce'],
    ['build a video streaming system on top of this', 'video'],
  ])('"%s" is %s', (text, id) => {
    expect(blueprintFor(text)?.id).toBe(id);
  });

  it('does not take over simple commands', () => {
    expect(blueprintFor('add a payment service')).toBeNull();
    expect(blueprintFor('connect Payment Service to Orders')).toBeNull();
    expect(blueprintFor('what is the payments flow')).toBeNull();
  });

  it('from scratch: proposes every part and connection, and the plan really applies', () => {
    const r = parseCommand(empty(), 'build a tweet flow from scratch');
    expect(r.kind).toBe('propose');
    if (r.kind !== 'propose') return;
    const done = executePlan(empty(), r.steps, buildAliases(empty()), () => randomUUID());
    if (!done.ok) throw new Error(JSON.stringify(done));
    expect(done.ok).toBe(true);
    const graph = done.doc.graph;
    expect(graph.nodes.length).toBe(BLUEPRINTS.find((b) => b.id === 'tweet-feed')!.parts.length);
    // no wrong or unusual connections, by the same review the advisor shows
    expect(reviewDiagram(graph, []).filter((f) => f.rule === 'connection')).toEqual([]);
  });

  it('on top of an existing system: reuses the gateway, sign-in and client, adds only what is missing', () => {
    const d = existing();
    const plan = planBlueprint(d, BLUEPRINTS.find((b) => b.id === 'payments')!);
    expect(plan.reused).toEqual(expect.arrayContaining(['Web Client', 'API Gateway', 'AWS Cognito']));
    expect(plan.added).not.toContain('API Gateway');
    expect(plan.added).toContain('Payment Service');
    // the client already reaches the gateway: that connection is not proposed again
    expect(plan.steps.filter((s) => s.type === 'CONNECT' && s.source === 'n1' && s.target === 'n2')).toHaveLength(0);
    const r = parseCommand(d, 'build a basic payments system on top of my system design');
    expect(r.kind).toBe('propose');
  });
});
