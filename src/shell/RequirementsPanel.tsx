import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Sparkles, ChevronDown, ChevronRight, CircleHelp, Eye, Link2, Loader2, Pencil, Plus, PlusCircle, Trash2, XCircle } from 'lucide-react';
import { CATEGORY_LABEL, NFR_CATEGORIES, REQUIREMENT_PRIORITIES, STATUS_LABEL, summariseChecks, type NfrCategory, type Requirement, type RequirementCheck, type RequirementKind, type RequirementPriority, type RequirementStatus } from '../contracts';
import { toFixAction } from '../advisor/rules';
import { applyFix } from '../advisor/useAdvisor';
import { PROMPT_DRAG_TYPE, askTinker, toggleHighlight } from '../ai/aiCommands';
import { useDiagramStore } from '../diagram/store';
import { useRequirementChecks, useRequirementsStore } from '../requirements/store';
import { useWorkspaceStore } from '../workspace/workspaceStore';
import { openRightTab } from './uiStore';

const STATUS_STYLE: Record<RequirementStatus, { icon: React.ReactNode; chip: string }> = {
  MET: { icon: <CheckCircle2 className="w-3.5 h-3.5" aria-hidden />, chip: 'bg-success-tint text-success-ink' },
  AT_RISK: { icon: <AlertTriangle className="w-3.5 h-3.5" aria-hidden />, chip: 'bg-amber-tint text-amber' },
  GAP: { icon: <XCircle className="w-3.5 h-3.5" aria-hidden />, chip: 'bg-danger/10 text-danger-ink' },
  UNCHECKED: { icon: <CircleHelp className="w-3.5 h-3.5" aria-hidden />, chip: 'bg-fill text-body' },
};
const PRIORITY_LABEL: Record<RequirementPriority, string> = { MUST: 'Must', SHOULD: 'Should', COULD: 'Could' };
const FIELD = 'w-full h-9 px-3 rounded-[10px] border border-line bg-canvas text-[13px] text-ink placeholder:text-muted outline-none focus:border-ink';

const TARGET_HINT: Partial<Record<NfrCategory, string>> = {
  AVAILABILITY: 'e.g. 99.9% uptime',
  PERFORMANCE: 'e.g. under 200 ms',
  SCALABILITY: 'e.g. 10k requests per second',
  DURABILITY: 'e.g. no data loss',
  SECURITY: 'e.g. SOC 2, encryption at rest',
  COMPLIANCE: 'e.g. GDPR, audit trail',
};

/** The form for a new requirement or for changing one. The kind decides which fields it has. */
const RequirementForm: React.FC<{ kind: RequirementKind; initial?: Requirement; onDone: () => void }> = ({ kind, initial, onDone }) => {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [detail, setDetail] = useState(initial?.detail ?? '');
  const [category, setCategory] = useState<NfrCategory>(initial?.category ?? 'AVAILABILITY');
  const [target, setTarget] = useState(initial?.target ?? '');
  const [priority, setPriority] = useState<RequirementPriority>(initial?.priority ?? 'MUST');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idBase = React.useId();
  const functional = kind === 'FUNCTIONAL';

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const store = useRequirementsStore.getState();
    const problem = initial
      ? await store.update(initial.id, { title: title.trim(), detail: detail.trim() || null, priority, ...(functional ? {} : { category, target: target.trim() || null }) })
      : await store.add({ kind, title: title.trim(), ...(detail.trim() ? { detail: detail.trim() } : {}), priority, ...(functional ? {} : { category, ...(target.trim() ? { target: target.trim() } : {}) }) });
    setBusy(false);
    if (problem) setError(problem);
    else onDone();
  };

  return (
    <form onSubmit={save} className="rounded-2xl bg-canvas p-3 space-y-2.5">
      {!functional && (
        <div>
          <label htmlFor={`${idBase}-cat`} className="block text-[12px] font-medium mb-1">
            What kind of quality is it?
          </label>
          <select id={`${idBase}-cat`} value={category} onChange={(e) => setCategory(e.target.value as NfrCategory)} className={FIELD}>
            {NFR_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </div>
      )}
      <div>
        <label htmlFor={`${idBase}-title`} className="block text-[12px] font-medium mb-1">
          {functional ? 'What must the system do?' : 'What is required?'}
        </label>
        <input id={`${idBase}-title`} autoFocus value={title} maxLength={140} onChange={(e) => setTitle(e.target.value)} placeholder={functional ? 'e.g. Customers can pay by card' : 'e.g. The site stays up during sales'} className={FIELD} />
      </div>
      {!functional && (
        <div>
          <label htmlFor={`${idBase}-target`} className="block text-[12px] font-medium mb-1">
            Target (optional)
          </label>
          <input id={`${idBase}-target`} value={target} maxLength={80} onChange={(e) => setTarget(e.target.value)} placeholder={TARGET_HINT[category] ?? 'A number or standard, if there is one'} className={FIELD} />
        </div>
      )}
      <div>
        <label htmlFor={`${idBase}-detail`} className="block text-[12px] font-medium mb-1">
          Details (optional)
        </label>
        <textarea id={`${idBase}-detail`} value={detail} maxLength={1000} onChange={(e) => setDetail(e.target.value)} rows={2} className={`${FIELD} h-auto py-2 resize-none`} />
      </div>
      <div role="radiogroup" aria-label="Priority" className="flex items-center gap-1.5">
        <span className="text-[12px] font-medium mr-1">Priority</span>
        {REQUIREMENT_PRIORITIES.map((p) => (
          <button key={p} type="button" role="radio" aria-checked={priority === p} onClick={() => setPriority(p)} className={`h-8 px-3 rounded-lg text-[12px] font-medium ${priority === p ? 'bg-inverse text-on-inverse' : 'bg-surface lifted text-body'}`}>
            {PRIORITY_LABEL[p]}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-[12px] text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2 pt-0.5">
        <button disabled={busy || !title.trim()} className="h-9 px-3.5 rounded-[10px] bg-primary hover:bg-primary-hover disabled:bg-line disabled:text-faint text-white text-[13px] font-medium flex items-center gap-1.5">
          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />} {initial ? 'Save requirement' : 'Add requirement'}
        </button>
        <button type="button" onClick={onDone} className="h-9 px-3 rounded-[10px] text-[13px] text-body hover:bg-fill">
          Cancel
        </button>
      </div>
    </form>
  );
};

/** Which components and connections a requirement is tied to. */
const LinkEditor: React.FC<{ requirement: Requirement }> = ({ requirement }) => {
  const nodes = useDiagramStore((s) => s.doc.graph.nodes);
  const edges = useDiagramStore((s) => s.doc.graph.edges);
  const nameOf = (id: string) => nodes.find((n) => n.id === id)?.name ?? 'a removed component';
  const toggle = (key: 'nodeIds' | 'edgeIds', id: string) => {
    const now = requirement[key];
    void useRequirementsStore.getState().update(requirement.id, { [key]: now.includes(id) ? now.filter((x) => x !== id) : [...now, id] });
  };
  const box = 'max-h-32 overflow-y-auto rounded-xl bg-surface lifted p-1.5';
  const row = 'flex items-center gap-2 px-1.5 py-1 rounded-md text-[12.5px] text-ink hover:bg-canvas cursor-pointer';
  return (
    <div className="space-y-2">
      <div>
        <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted mb-1">Components that deliver it</div>
        <div className={box}>
          {nodes.length === 0 && <p className="px-1.5 py-1 text-[12px] text-muted">Nothing is drawn yet.</p>}
          {nodes.map((n) => (
            <label key={n.id} className={row}>
              <input type="checkbox" checked={requirement.nodeIds.includes(n.id)} onChange={() => toggle('nodeIds', n.id)} />
              <span className="truncate">{n.name}</span>
            </label>
          ))}
        </div>
      </div>
      {edges.length > 0 && (
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted mb-1">Connections it is about</div>
          <div className={box}>
            {edges.map((e) => (
              <label key={e.id} className={row}>
                <input type="checkbox" checked={requirement.edgeIds.includes(e.id)} onChange={() => toggle('edgeIds', e.id)} />
                <span className="truncate">
                  {nameOf(e.sourceNodeId)} → {nameOf(e.targetNodeId)}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

const RequirementCard: React.FC<{ requirement: Requirement; check: RequirementCheck | undefined; canEdit: boolean }> = ({ requirement: r, check, canEdit }) => {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [linking, setLinking] = useState(false);
  const [busy, setBusy] = useState(false);
  const nodes = useDiagramStore((s) => s.doc.graph.nodes);
  const status = check?.status ?? 'UNCHECKED';
  const style = STATUS_STYLE[status];
  const linked = r.nodeIds.map((id) => nodes.find((n) => n.id === id)).filter((n): n is NonNullable<typeof n> => !!n);
  const first = check?.fixes[0];

  if (editing) return <RequirementForm kind={r.kind} initial={r} onDone={() => setEditing(false)} />;
  const open_ = status === 'GAP' || status === 'AT_RISK';
  const prompt = `Meet the requirement "${r.title}"`;
  return (
    <div
      className="rounded-2xl bg-surface lifted p-3"
      draggable={open_}
      onDragStart={(e) => {
        e.dataTransfer.setData(PROMPT_DRAG_TYPE, prompt);
        e.dataTransfer.setData('text/plain', prompt);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      title={open_ ? 'Drag this onto tinker to ask it to meet this requirement' : undefined}
    >
      <div className="flex items-start gap-2">
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="mt-0.5 p-0.5 rounded text-muted hover:text-ink" aria-label={open ? 'Hide details' : 'Show details'}>
          {open ? <ChevronDown className="w-4 h-4" aria-hidden /> : <ChevronRight className="w-4 h-4" aria-hidden />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium text-ink leading-snug">{r.title}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className={`inline-flex items-center gap-1 h-5 px-1.5 rounded-md text-[11px] font-medium whitespace-nowrap ${style.chip}`}>
              {style.icon}
              {STATUS_LABEL[status]}
            </span>
            {r.category && <span className="h-5 px-1.5 rounded-md bg-fill text-[11px] text-body inline-flex items-center whitespace-nowrap">{CATEGORY_LABEL[r.category]}</span>}
            {r.target && <span className="h-5 px-1.5 rounded-md bg-blue-tint text-blue text-[11px] inline-flex items-center whitespace-nowrap">{r.target}</span>}
            <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">{PRIORITY_LABEL[r.priority]}</span>
          </div>
          {check && <p className="pretty mt-2 text-[12.5px] leading-relaxed text-body">{check.summary}</p>}
        </div>
      </div>

      {(first || check?.evidence.length) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 pl-6">
          {check && check.evidence.length > 0 && (
            <button onClick={() => toggleHighlight(check.evidence)} className="flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-canvas text-[12px] font-medium text-ink hover:bg-fill">
              <Eye className="w-3.5 h-3.5" aria-hidden /> Show
            </button>
          )}
          {first && canEdit && (
            <button
              onClick={async () => {
                setBusy(true);
                await applyFix(toFixAction(first));
                setBusy(false);
              }}
              disabled={busy}
              className="flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-canvas text-[12px] font-medium text-ink hover:bg-primary hover:text-white disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> : <PlusCircle className="w-3.5 h-3.5" aria-hidden />} {first.label}
            </button>
          )}
        </div>
      )}

      {open_ && canEdit && (
        <div className="mt-1.5 pl-6">
          <button onClick={() => void askTinker(prompt)} className="flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-canvas text-[12px] font-medium text-ink hover:bg-fill">
            <Sparkles className="w-3.5 h-3.5" aria-hidden /> Ask tinker to meet it
          </button>
        </div>
      )}

      {open && (
        <div className="mt-3 pl-6 space-y-3">
          {r.detail && <p className="pretty text-[12.5px] leading-relaxed text-body">{r.detail}</p>}
          <div className="flex flex-wrap items-center gap-1.5">
            {linked.length === 0 && r.nodeIds.length === 0 && <span className="text-[12px] text-muted">No components linked yet.</span>}
            {linked.map((n) => (
              <button key={n.id} onClick={() => toggleHighlight([n.id])} className="h-6 px-2 rounded-md bg-canvas text-[12px] text-ink hover:bg-fill">
                {n.name}
              </button>
            ))}
            {r.nodeIds.length > linked.length && <span className="text-[12px] text-danger">{r.nodeIds.length - linked.length} linked component(s) removed</span>}
          </div>
          {canEdit && (
            <div className="flex items-center gap-1">
              <button onClick={() => setLinking((l) => !l)} aria-expanded={linking} className="flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-[12px] text-body hover:text-ink hover:bg-canvas">
                <Link2 className="w-3.5 h-3.5" aria-hidden /> Link components
              </button>
              <button onClick={() => setEditing(true)} className="flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-[12px] text-body hover:text-ink hover:bg-canvas">
                <Pencil className="w-3.5 h-3.5" aria-hidden /> Edit
              </button>
              <button
                onClick={() => {
                  if (window.confirm(`Delete the requirement "${r.title}"?`)) void useRequirementsStore.getState().remove(r.id);
                }}
                className="ml-auto flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-[12px] text-body hover:text-danger hover:bg-danger/10"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden /> Delete
              </button>
            </div>
          )}
          {linking && canEdit && <LinkEditor requirement={r} />}
        </div>
      )}
    </div>
  );
};

/** One of the two sections: functional (what it does) or non-functional (how well). */
const Section: React.FC<{ kind: RequirementKind; requirements: Requirement[]; checks: Map<string, RequirementCheck>; canEdit: boolean }> = ({ kind, requirements, checks, canEdit }) => {
  const [adding, setAdding] = useState(false);
  const functional = kind === 'FUNCTIONAL';
  const counts = summariseChecks(requirements.map((r) => checks.get(r.id)).filter((c): c is RequirementCheck => !!c));
  const open = counts.GAP + counts.AT_RISK;
  return (
    <section aria-label={functional ? 'Functional requirements' : 'Non-functional requirements'} className="mb-6">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold text-ink">{functional ? 'Functional' : 'Non-functional'}</h3>
          <p className="text-[12px] text-muted">{functional ? 'What the system must do' : 'How well it must do it'}</p>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {requirements.length > 0 && (
            <span className={`tabular h-5 px-1.5 rounded-md text-[11px] font-medium inline-flex items-center whitespace-nowrap ${open > 0 ? 'bg-amber-tint text-amber' : 'bg-success-tint text-success-ink'}`}>
              {open > 0 ? `${open} need attention` : 'All good'}
            </span>
          )}
          {canEdit && !adding && (
            <button onClick={() => setAdding(true)} className="h-8 px-2.5 rounded-lg bg-surface lifted text-[12.5px] font-medium text-ink flex items-center gap-1">
              <Plus className="w-3.5 h-3.5" aria-hidden /> Add
            </button>
          )}
        </div>
      </div>
      <div className="space-y-2">
        {adding && <RequirementForm kind={kind} onDone={() => setAdding(false)} />}
        {requirements.map((r) => (
          <RequirementCard key={r.id} requirement={r} check={checks.get(r.id)} canEdit={canEdit} />
        ))}
        {requirements.length === 0 && !adding && (
          <div className="rounded-2xl border border-dashed border-line-strong px-4 py-5 text-center">
            <p className="text-[13px] text-body">{functional ? 'No functional requirements yet.' : 'No non-functional requirements yet.'}</p>
            <p className="mt-0.5 text-[12px] text-muted">{functional ? 'Write what users must be able to do, for example "Customers can pay by card".' : 'Write how well it must work, for example "Stays up at 99.9%" or "Pages load in under 200 ms".'}</p>
            {canEdit && (
              <button onClick={() => setAdding(true)} className="mt-3 h-9 px-3.5 rounded-[10px] bg-primary hover:bg-primary-hover text-white text-[13px] font-medium">
                {functional ? 'Add a functional requirement' : 'Add a non-functional requirement'}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
};

/** The Requirements tab: what the diagram must do and how well, judged against the drawing. */
export const RequirementsPanel: React.FC = () => {
  const requirements = useRequirementsStore((s) => s.requirements);
  const loading = useRequirementsStore((s) => s.loading);
  const error = useRequirementsStore((s) => s.error);
  const hasDiagram = useDiagramStore((s) => s.doc.diagram !== null);
  const canEdit = useWorkspaceStore((s) => s.workspace?.role !== 'VIEWER');
  const checks = useRequirementChecks();
  const byId = useMemo(() => new Map(checks.map((c) => [c.requirementId, c])), [checks]);
  const counts = summariseChecks(checks);
  const fr = requirements.filter((r) => r.kind === 'FUNCTIONAL');
  const nfr = requirements.filter((r) => r.kind === 'NON_FUNCTIONAL');

  if (!hasDiagram) return <p className="p-6 text-[13px] text-muted">Open a diagram to write its requirements.</p>;
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
      {error && (
        <p role="alert" className="mb-3 text-[12.5px] text-danger">
          {error}
        </p>
      )}
      {requirements.length > 0 && (
        <div className="mb-5 rounded-2xl bg-surface lifted p-3">
          <div className="flex items-baseline justify-between">
            <span className="text-[13px] font-medium text-ink">Against the current design</span>
            <span className="tabular text-[12px] text-muted">{requirements.length} requirement{requirements.length === 1 ? '' : 's'}</span>
          </div>
          <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-fill" role="img" aria-label={`${counts.MET} look met, ${counts.AT_RISK} at risk, ${counts.GAP} not covered, ${counts.UNCHECKED} not checked`}>
            <span className="bg-success" style={{ width: `${(counts.MET / requirements.length) * 100}%` }} />
            <span className="bg-amber" style={{ width: `${(counts.AT_RISK / requirements.length) * 100}%` }} />
            <span className="bg-danger" style={{ width: `${(counts.GAP / requirements.length) * 100}%` }} />
          </div>
          <p className="tabular mt-2 text-[12px] text-body">
            {counts.MET} look met · {counts.AT_RISK} at risk · {counts.GAP} not covered · {counts.UNCHECKED} not checked
          </p>
          {counts.GAP + counts.AT_RISK > 0 && (
            <button
              onClick={() => {
                openRightTab('chat');
                setTimeout(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message to Tinker"]')?.focus(), 50);
              }}
              className="mt-2 text-[12px] text-primary-hover hover:underline"
            >
              Ask tinker to “meet the requirements”
            </button>
          )}
        </div>
      )}
      {loading && requirements.length === 0 ? (
        <div className="py-8 flex justify-center text-muted" role="status" aria-label="Loading requirements">
          <Loader2 className="w-5 h-5 animate-spin" />
        </div>
      ) : (
        <>
          <Section kind="FUNCTIONAL" requirements={fr} checks={byId} canEdit={canEdit} />
          <Section kind="NON_FUNCTIONAL" requirements={nfr} checks={byId} canEdit={canEdit} />
        </>
      )}
    </div>
  );
};
