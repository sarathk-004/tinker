import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { evaluateRequirements, type CreateRequirementRequest, type Requirement, type RequirementCheck, type UpdateRequirementRequest } from '../contracts';
import { ApiError } from '../api/client';
import { api } from '../document/instance';
import { useDiagramStore } from '../diagram/store';

interface RequirementsState {
  diagramId: string | null;
  requirements: Requirement[];
  loading: boolean;
  error: string | null;
  load(diagramId: string | null): Promise<void>;
  /** Each returns a message to show, or null on success. */
  add(body: CreateRequirementRequest): Promise<string | null>;
  update(id: string, patch: UpdateRequirementRequest): Promise<string | null>;
  remove(id: string): Promise<string | null>;
  reset(): void;
}

const say = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Something went wrong.');

export const useRequirementsStore = create<RequirementsState>((set, get) => ({
  diagramId: null,
  requirements: [],
  loading: false,
  error: null,

  async load(diagramId) {
    if (!diagramId) return set({ diagramId: null, requirements: [], loading: false, error: null });
    set({ diagramId, loading: true, error: null, requirements: get().diagramId === diagramId ? get().requirements : [] });
    try {
      const requirements = await api.requirements(diagramId);
      if (get().diagramId === diagramId) set({ requirements, loading: false });
    } catch (e) {
      if (get().diagramId === diagramId) set({ loading: false, error: say(e) });
    }
  },

  async add(body) {
    const id = get().diagramId;
    if (!id) return 'Open a diagram first.';
    try {
      const made = await api.createRequirement(id, body);
      set({ requirements: [...get().requirements, made] });
      return null;
    } catch (e) {
      return say(e);
    }
  },

  async update(requirementId, patch) {
    try {
      const next = await api.updateRequirement(requirementId, patch);
      set({ requirements: get().requirements.map((r) => (r.id === requirementId ? next : r)) });
      return null;
    } catch (e) {
      return say(e);
    }
  },

  async remove(requirementId) {
    try {
      await api.deleteRequirement(requirementId);
      set({ requirements: get().requirements.filter((r) => r.id !== requirementId) });
      return null;
    } catch (e) {
      return say(e);
    }
  },

  reset: () => set({ diagramId: null, requirements: [], loading: false, error: null }),
}));

/** Keep the requirements in step with the open diagram. Mount once, near the top of the signed-in app. */
export function useRequirementsSync(): void {
  const diagramId = useDiagramStore((s) => s.doc.diagram?.id ?? null);
  useEffect(() => {
    void useRequirementsStore.getState().load(diagramId);
  }, [diagramId]);
}

/** How the drawing stands against each requirement, recomputed as either changes. The same function tinker and the review use. */
export function useRequirementChecks(): RequirementCheck[] {
  const requirements = useRequirementsStore((s) => s.requirements);
  const nodes = useDiagramStore((s) => s.doc.graph.nodes);
  const edges = useDiagramStore((s) => s.doc.graph.edges);
  return useMemo(
    () =>
      evaluateRequirements(
        nodes.map((n) => ({ id: n.id, name: n.name, kind: n.kind, technology: n.technology ?? null, icon: typeof n.metadata['icon'] === 'string' ? (n.metadata['icon'] as string) : null })),
        edges.map((e) => ({ id: e.id, source: e.sourceNodeId, target: e.targetNodeId })),
        requirements,
      ),
    [requirements, nodes, edges],
  );
}
