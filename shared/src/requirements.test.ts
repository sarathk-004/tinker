import { describe, expect, it } from 'vitest';
import { createRequirementRequestSchema, evaluateRequirements, renderRequirements, summariseChecks, type EvalEdge, type EvalNode, type Requirement } from './requirements.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const node = (n: number, name: string, kind = 'SERVICE', technology?: string): EvalNode => ({ id: id(n), name, kind, technology });
const edge = (a: number, b: number): EvalEdge => ({ id: id(900 + a * 10 + b), source: id(a), target: id(b) });
let counter = 500;
const req = (over: Partial<Requirement> & Pick<Requirement, 'kind' | 'title'>): Requirement => ({
  id: id(counter++),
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
const check = (nodes: EvalNode[], edges: EvalEdge[], r: Requirement) => evaluateRequirements(nodes, edges, [r])[0]!;

const SHOP_NODES = [node(1, 'Web App', 'CLIENT'), node(2, 'API Gateway', 'GATEWAY'), node(3, 'Orders Service'), node(4, 'Orders DB', 'DATABASE', 'PostgreSQL'), node(5, 'Redis', 'CACHE')];
const SHOP_EDGES = [edge(1, 2), edge(2, 3), edge(3, 4), edge(3, 5)];

describe('functional requirements', () => {
  it('are met by the components they are linked to, and a gap when those are gone', () => {
    const linked = check(SHOP_NODES, SHOP_EDGES, req({ kind: 'FUNCTIONAL', title: 'Customers can place orders', nodeIds: [id(3)] }));
    expect(linked).toMatchObject({ status: 'MET' });
    expect(linked.summary).toContain('Orders Service');
    const gone = check(SHOP_NODES, SHOP_EDGES, req({ kind: 'FUNCTIONAL', title: 'Customers can place orders', nodeIds: [id(77)] }));
    expect(gone.status).toBe('GAP');
  });

  it('are a gap when the words ask for something the drawing does not have, with a fix that adds it', () => {
    const c = check(SHOP_NODES, SHOP_EDGES, req({ kind: 'FUNCTIONAL', title: 'Customers can pay by card' }));
    expect(c.status).toBe('GAP');
    expect(c.fixes[0]).toMatchObject({ component: { name: 'Payment Service' }, callers: [id(2)] });
    const search = check(SHOP_NODES, SHOP_EDGES, req({ kind: 'FUNCTIONAL', title: 'Full-text search of products' }));
    expect(search.fixes[0]!.component.technology).toContain('OpenSearch');
  });

  it('look covered when something in the drawing provides it, and are unchecked when nothing is said', () => {
    expect(check([...SHOP_NODES, node(6, 'Stripe', 'EXTERNAL')], SHOP_EDGES, req({ kind: 'FUNCTIONAL', title: 'Take payments' })).status).toBe('MET');
    expect(check(SHOP_NODES, SHOP_EDGES, req({ kind: 'FUNCTIONAL', title: 'Customers feel delighted' })).status).toBe('UNCHECKED');
  });
});

describe('non-functional requirements are judged by category', () => {
  const nfr = (category: Requirement['category'], extra: Partial<Requirement> = {}) => req({ kind: 'NON_FUNCTIONAL', category, title: `${category}`, ...extra });

  it('availability: no load balancer and a single database are risks; redundancy satisfies it', () => {
    const bare = [node(1, 'Web App', 'CLIENT'), node(3, 'Orders Service'), node(4, 'Orders DB', 'DATABASE', 'PostgreSQL')];
    const risky = check(bare, [edge(1, 3), edge(3, 4)], nfr('AVAILABILITY', { target: '99.95%' }));
    expect(risky.status).toBe('AT_RISK');
    expect(risky.fixes.some((f) => f.component.name === 'Load Balancer')).toBe(true);
    const solid = check([...SHOP_NODES.slice(0, 3), node(4, 'Orders DB', 'DATABASE', 'PostgreSQL multi-AZ')], SHOP_EDGES.slice(0, 3), nfr('AVAILABILITY'));
    expect(solid.status).toBe('MET');
  });

  it('performance: a database read with no cache is a risk and a cache fixes it', () => {
    const noCache = check(SHOP_NODES.filter((n) => n.kind !== 'CACHE'), SHOP_EDGES.slice(0, 3), nfr('PERFORMANCE', { target: 'under 200 ms' }));
    expect(noCache.status).toBe('AT_RISK');
    expect(noCache.fixes[0]).toMatchObject({ component: { kind: 'CACHE' }, callers: [id(3)] });
    expect(check(SHOP_NODES, SHOP_EDGES, nfr('PERFORMANCE')).status).toBe('MET');
  });

  it('security: sign-in and edge protection are expected when there are clients', () => {
    const c = check(SHOP_NODES, SHOP_EDGES, nfr('SECURITY'));
    expect(c.status).toBe('AT_RISK');
    expect(c.fixes.map((f) => f.component.name)).toEqual(expect.arrayContaining(['Authentication', 'Web Firewall']));
    const direct = check([node(1, 'Web App', 'CLIENT'), node(4, 'Orders DB', 'DATABASE')], [edge(1, 4)], nfr('SECURITY'));
    expect(direct.summary).toContain('straight to a data store');
  });

  it('observability, durability, compliance, scalability and the rest each have an honest answer', () => {
    expect(check(SHOP_NODES, SHOP_EDGES, nfr('OBSERVABILITY')).status).toBe('GAP');
    expect(check([...SHOP_NODES, node(6, 'CloudWatch')], SHOP_EDGES, nfr('OBSERVABILITY')).status).toBe('MET');
    expect(check(SHOP_NODES, SHOP_EDGES, nfr('DURABILITY')).status).toBe('AT_RISK');
    expect(check([node(3, 'Orders Service')], [], nfr('DURABILITY')).status).toBe('UNCHECKED');
    expect(check(SHOP_NODES, SHOP_EDGES, nfr('COMPLIANCE')).status).toBe('AT_RISK');
    expect(check([node(2, 'API Gateway', 'GATEWAY'), node(3, 'Orders Service'), node(6, 'Job Queue', 'QUEUE')], [edge(2, 3), edge(3, 6)], nfr('SCALABILITY')).status).toBe('MET');
    expect(check([node(3, 'Orders Service'), node(6, 'Billing Service')], [edge(3, 6)], nfr('SCALABILITY')).status).toBe('AT_RISK');
    expect(check(SHOP_NODES, SHOP_EDGES, nfr('COST')).status).toBe('UNCHECKED');
    expect(check(SHOP_NODES, SHOP_EDGES, nfr('CONSISTENCY', { target: 'strong consistency' })).status).toBe('AT_RISK'); // a cache can serve stale data
  });

  it('an empty drawing is unchecked, never failed', () => {
    expect(check([], [], nfr('AVAILABILITY')).status).toBe('UNCHECKED');
  });
});

describe('fixes only connect what may legitimately connect (the CloudFront / Route 53 mistake)', () => {
  const FRONT = [
    node(1, 'Web Client', 'CLIENT'),
    { ...node(2, 'CloudFront CDN', 'GATEWAY', 'Amazon CloudFront'), icon: 'cloudfront' },
    { ...node(3, 'Route 53 DNS', 'GATEWAY', 'Amazon Route 53'), icon: 'route53' },
    { ...node(4, 'Network Load Balancer', 'GATEWAY', 'Elastic Load Balancing'), icon: 'elb' },
    node(5, 'Redis', 'CACHE'),
    node(6, 'Amazon RDS', 'DATABASE', 'Amazon RDS (PostgreSQL)'),
  ];
  const FRONT_EDGES = [edge(1, 2), edge(2, 3), edge(3, 4), edge(4, 5), edge(5, 6)];

  it('a payment service is called by the load balancer, never by the CDN or DNS', () => {
    const c = check(FRONT, FRONT_EDGES, req({ kind: 'FUNCTIONAL', title: 'Customers can pay by card' }));
    expect(c.fixes[0]!.component.name).toBe('Payment Service');
    expect(c.fixes[0]!.callers).toEqual([id(4)]);
    expect(c.fixes[0]!.callers).not.toContain(id(2));
    expect(c.fixes[0]!.callers).not.toContain(id(3));
  });

  it('with no load balancer or gateway at all, a payment service gets no front-door caller (and CDN or DNS are never offered)', () => {
    const nodes = [node(1, 'Web Client', 'CLIENT'), { ...node(2, 'CloudFront CDN', 'GATEWAY'), icon: 'cloudfront' }, { ...node(3, 'Route 53 DNS', 'GATEWAY'), icon: 'route53' }];
    const c = check(nodes, [edge(1, 2), edge(2, 3)], req({ kind: 'FUNCTIONAL', title: 'Take payments' }));
    expect(c.fixes[0]!.callers).toEqual([]);
  });

  it('a load balancer is added behind the front of the system, in front of the services', () => {
    const nodes = [node(1, 'Web Client', 'CLIENT'), { ...node(2, 'CloudFront CDN', 'GATEWAY'), icon: 'cloudfront' }, node(3, 'Orders Service')];
    const c = check(nodes, [edge(1, 2)], req({ kind: 'NON_FUNCTIONAL', category: 'AVAILABILITY', title: 'Stays up' }));
    const lb = c.fixes.find((x) => x.component.name === 'Load Balancer')!;
    expect(lb.callers).toEqual([id(2)]); // the CDN may call a load balancer (an origin)
    expect(lb.callees).toEqual([id(3)]);
  });

  it('a load balancer or CDN in the diagram counts as the front door only if it really is one', () => {
    const nodes = [node(1, 'Web Client', 'CLIENT'), { ...node(2, 'CloudFront CDN', 'GATEWAY'), icon: 'cloudfront' }, node(3, 'Orders Service')];
    const c = check(nodes, [edge(1, 2), edge(2, 3)], req({ kind: 'NON_FUNCTIONAL', category: 'AVAILABILITY', title: 'Stays up' }));
    expect(c.status).toBe('AT_RISK'); // a CDN is not a load balancer
  });
});

describe('the rest', () => {
  it('counts statuses and renders the requirements for a model', () => {
    const a = req({ kind: 'FUNCTIONAL', title: 'Take payments' });
    const b = req({ kind: 'NON_FUNCTIONAL', category: 'OBSERVABILITY', title: 'Know when it breaks', target: 'alerts within 1 min' });
    const checks = evaluateRequirements(SHOP_NODES, SHOP_EDGES, [a, b]);
    expect(summariseChecks(checks)).toMatchObject({ GAP: 2 });
    const text = renderRequirements([a, b], checks, (nodeId) => SHOP_NODES.find((n) => n.id === nodeId)?.name);
    expect(text).toContain('Functional requirements:');
    expect(text).toContain('Non-functional requirements:');
    expect(text).toContain('{Observability}');
    expect(text).toContain('Not covered');
  });

  it('only a non-functional requirement may carry a category', () => {
    expect(createRequirementRequestSchema.safeParse({ kind: 'FUNCTIONAL', title: 'x', category: 'SECURITY' }).success).toBe(false);
    expect(createRequirementRequestSchema.safeParse({ kind: 'NON_FUNCTIONAL', title: 'x', category: 'SECURITY' }).success).toBe(true);
    expect(createRequirementRequestSchema.safeParse({ kind: 'FUNCTIONAL', title: '' }).success).toBe(false);
  });
});
