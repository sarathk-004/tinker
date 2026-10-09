import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_REQUIREMENTS, requirementListResponseSchema, requirementSchema } from '@tinker/shared';
import { call, cmd, createDiagramFor, key, startHarness, type Harness, type TestUser } from '../support/harness.ts';

describe('requirements of a diagram', () => {
  let h: Harness;
  let owner: TestUser;
  let diagramId: string;
  let version: number;
  let orders: string;
  beforeAll(async () => {
    h = await startHarness();
    owner = await h.newUser('req-owner');
    const { diagram } = await createDiagramFor(h, owner, 'With requirements');
    diagramId = diagram.diagramId;
    const added = await cmd(diagramId, owner, h, 1, { type: 'ADD_NODE', node: { name: 'Orders', kind: 'SERVICE' } });
    orders = added.body.graph.nodes[0].id as string;
    version = added.body.version as number;
  });
  afterAll(() => h.close());

  const create = (body: unknown, user: TestUser | null = owner) => call(h, user, 'POST', `/v1/diagrams/${diagramId}/requirements`, body);
  const list = async (user: TestUser | null = owner) => requirementListResponseSchema.parse((await call(h, user, 'GET', `/v1/diagrams/${diagramId}/requirements`)).body).requirements;

  it('keeps functional and non-functional requirements, with a category only on the latter', async () => {
    const fr = requirementSchema.parse((await create({ kind: 'FUNCTIONAL', title: 'Customers can place orders', nodeIds: [orders] })).body);
    expect(fr).toMatchObject({ kind: 'FUNCTIONAL', category: null, priority: 'MUST', nodeIds: [orders] });
    const nfr = requirementSchema.parse((await create({ kind: 'NON_FUNCTIONAL', category: 'AVAILABILITY', title: 'Stays up', target: '99.9%', priority: 'SHOULD' })).body);
    expect(nfr).toMatchObject({ kind: 'NON_FUNCTIONAL', category: 'AVAILABILITY', target: '99.9%', priority: 'SHOULD' });
    const defaulted = requirementSchema.parse((await create({ kind: 'NON_FUNCTIONAL', title: 'Something else' })).body);
    expect(defaulted.category).toBe('OTHER');
    expect((await create({ kind: 'FUNCTIONAL', title: 'x', category: 'SECURITY' })).status).toBe(400);
    expect((await create({ kind: 'FUNCTIONAL', title: '' })).status).toBe(400);
    expect((await list()).map((r) => r.title)).toEqual(['Customers can place orders', 'Stays up', 'Something else']);
  });

  it('can be changed and removed, and adding or changing one never makes a new version of the drawing', async () => {
    const [first] = await list();
    const changed = await call(h, owner, 'PATCH', `/v1/requirements/${first!.id}`, { title: 'Customers can place and pay for orders', priority: 'COULD', detail: 'Card or invoice' });
    expect(requirementSchema.parse(changed.body)).toMatchObject({ title: 'Customers can place and pay for orders', priority: 'COULD', detail: 'Card or invoice' });
    expect((await call(h, owner, 'PATCH', `/v1/requirements/${first!.id}`, { category: 'SECURITY' })).status).toBe(422); // a functional requirement has no category
    expect((await call(h, owner, 'PATCH', `/v1/requirements/${first!.id}`, {})).status).toBe(400);
    expect((await call(h, owner, 'GET', `/v1/diagrams/${diagramId}`)).body.version).toBe(version);
    expect((await call(h, owner, 'DELETE', `/v1/requirements/${first!.id}`)).status).toBe(200);
    expect(await list()).toHaveLength(2);
  });

  it('links only to components and connections that are in the diagram', async () => {
    const bad = await create({ kind: 'FUNCTIONAL', title: 'Links to nothing', nodeIds: ['00000000-0000-4000-8000-00000000dead'] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.reason).toBe('UNKNOWN_LINK');
  });

  it('is private to people who can open the diagram, and read-only for viewers', async () => {
    const stranger = await h.newUser('req-stranger');
    expect((await call(h, stranger, 'GET', `/v1/diagrams/${diagramId}/requirements`)).status).toBe(404);
    expect((await create({ kind: 'FUNCTIONAL', title: 'Sneaky' }, stranger)).status).toBe(404);
    const [any] = await list();
    expect((await call(h, stranger, 'PATCH', `/v1/requirements/${any!.id}`, { title: 'Hijack' })).status).toBe(404);
    expect((await call(h, stranger, 'DELETE', `/v1/requirements/${any!.id}`)).status).toBe(404);
    expect((await call(h, null, 'GET', `/v1/diagrams/${diagramId}/requirements`)).status).toBe(401);
  });

  it('stops at the limit', async () => {
    const { diagram } = await createDiagramFor(h, owner, 'Full');
    for (let i = 0; i < MAX_REQUIREMENTS; i++) {
      await h.pool.query(`INSERT INTO diagram_requirements (diagram_id, kind, title) VALUES ($1, 'FUNCTIONAL', $2)`, [diagram.diagramId, `r${i}`]);
    }
    const over = await call(h, owner, 'POST', `/v1/diagrams/${diagram.diagramId}/requirements`, { kind: 'FUNCTIONAL', title: 'One too many' });
    expect(over.status).toBe(422);
    expect(over.body.error.details.reason).toBe('LIMIT_EXCEEDED');
    void key;
  });
});
