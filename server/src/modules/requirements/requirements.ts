import { MAX_REQUIREMENTS, type CreateRequirementRequest, type Requirement, type UpdateRequirementRequest } from '@tinker/shared';
import { withTransaction, type Pool, type Queryable } from '../../infrastructure/database/pool.ts';
import { AppError } from '../../infrastructure/http/errors.ts';
import { authorizeDiagram } from '../workspaces/access.ts';

interface Row {
  id: string;
  kind: Requirement['kind'];
  category: Requirement['category'];
  title: string;
  detail: string | null;
  target: string | null;
  priority: Requirement['priority'];
  node_ids: string[];
  edge_ids: string[];
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = 'id, kind, category, title, detail, target, priority, node_ids, edge_ids, created_at, updated_at';

const toRequirement = (r: Row): Requirement => ({
  id: r.id,
  kind: r.kind,
  category: r.category,
  title: r.title,
  detail: r.detail,
  target: r.target,
  priority: r.priority,
  nodeIds: r.node_ids,
  edgeIds: r.edge_ids,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

/** The requirements of a diagram, oldest first, with no access check (for code that has already authorized the diagram). */
export async function loadRequirements(db: Queryable, diagramId: string): Promise<Requirement[]> {
  const { rows } = await db.query<Row>(`SELECT ${COLUMNS} FROM diagram_requirements WHERE diagram_id = $1 ORDER BY created_at, id`, [diagramId]);
  return rows.map(toRequirement);
}

export async function listRequirements(pool: Pool, userId: string, diagramId: string): Promise<Requirement[]> {
  await authorizeDiagram(pool, userId, diagramId, 'view');
  return loadRequirements(pool, diagramId);
}

/** Links may only point at components and connections that are in this diagram right now. */
async function checkLinks(db: Queryable, diagramId: string, nodeIds: readonly string[] = [], edgeIds: readonly string[] = []): Promise<void> {
  if (nodeIds.length === 0 && edgeIds.length === 0) return;
  const { rows } = await db.query<{ graph: { nodes: Array<{ id: string }>; edges: Array<{ id: string }> } }>(`SELECT graph FROM diagrams WHERE id = $1 AND deleted_at IS NULL`, [diagramId]);
  const graph = rows[0]?.graph;
  const nodes = new Set(graph?.nodes.map((n) => n.id));
  const edges = new Set(graph?.edges.map((e) => e.id));
  if (nodeIds.some((id) => !nodes.has(id)) || edgeIds.some((id) => !edges.has(id))) {
    throw new AppError('DOMAIN_VALIDATION_FAILED', 'A linked component or connection is not in this diagram.', { reason: 'UNKNOWN_LINK' });
  }
}

export async function createRequirement(pool: Pool, userId: string, diagramId: string, input: CreateRequirementRequest): Promise<Requirement> {
  return withTransaction(pool, async (tx) => {
    await authorizeDiagram(tx, userId, diagramId, 'modify');
    const count = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM diagram_requirements WHERE diagram_id = $1`, [diagramId]);
    if ((count.rows[0]?.n ?? 0) >= MAX_REQUIREMENTS) {
      throw new AppError('DOMAIN_VALIDATION_FAILED', `A diagram can have up to ${MAX_REQUIREMENTS} requirements.`, { reason: 'LIMIT_EXCEEDED', limit: MAX_REQUIREMENTS });
    }
    await checkLinks(tx, diagramId, input.nodeIds, input.edgeIds);
    const category = input.kind === 'NON_FUNCTIONAL' ? (input.category ?? 'OTHER') : null;
    const { rows } = await tx.query<Row>(
      `INSERT INTO diagram_requirements (diagram_id, kind, category, title, detail, target, priority, node_ids, edge_ids, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10) RETURNING ${COLUMNS}`,
      [diagramId, input.kind, category, input.title, input.detail || null, input.target || null, input.priority ?? 'MUST', JSON.stringify(input.nodeIds ?? []), JSON.stringify(input.edgeIds ?? []), userId],
    );
    return toRequirement(rows[0]!);
  });
}

export async function updateRequirement(pool: Pool, userId: string, requirementId: string, input: UpdateRequirementRequest): Promise<Requirement> {
  return withTransaction(pool, async (tx) => {
    const found = await tx.query<{ diagram_id: string; kind: Requirement['kind'] }>(`SELECT diagram_id, kind FROM diagram_requirements WHERE id = $1 FOR UPDATE`, [requirementId]);
    const row = found.rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Requirement not found.');
    await authorizeDiagram(tx, userId, row.diagram_id, 'modify'); // a stranger sees "not found" (404), a viewer is refused
    if (input.category !== undefined && input.category !== null && row.kind === 'FUNCTIONAL') throw new AppError('DOMAIN_VALIDATION_FAILED', 'Only non-functional requirements have a category.', { reason: 'NO_CATEGORY' });
    await checkLinks(tx, row.diagram_id, input.nodeIds, input.edgeIds);
    const { rows } = await tx.query<Row>(
      `UPDATE diagram_requirements SET
         category = CASE WHEN $2::boolean THEN $3 ELSE category END,
         title = COALESCE($4, title),
         detail = CASE WHEN $5::boolean THEN $6 ELSE detail END,
         target = CASE WHEN $7::boolean THEN $8 ELSE target END,
         priority = COALESCE($9, priority),
         node_ids = COALESCE($10::jsonb, node_ids),
         edge_ids = COALESCE($11::jsonb, edge_ids),
         updated_at = now()
       WHERE id = $1 RETURNING ${COLUMNS}`,
      [
        requirementId,
        input.category !== undefined,
        input.category ?? null,
        input.title ?? null,
        input.detail !== undefined,
        input.detail || null,
        input.target !== undefined,
        input.target || null,
        input.priority ?? null,
        input.nodeIds ? JSON.stringify(input.nodeIds) : null,
        input.edgeIds ? JSON.stringify(input.edgeIds) : null,
      ],
    );
    return toRequirement(rows[0]!);
  });
}

export async function deleteRequirement(pool: Pool, userId: string, requirementId: string): Promise<void> {
  await withTransaction(pool, async (tx) => {
    const found = await tx.query<{ diagram_id: string }>(`SELECT diagram_id FROM diagram_requirements WHERE id = $1 FOR UPDATE`, [requirementId]);
    const row = found.rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Requirement not found.');
    await authorizeDiagram(tx, userId, row.diagram_id, 'modify');
    await tx.query(`DELETE FROM diagram_requirements WHERE id = $1`, [requirementId]);
  });
}
