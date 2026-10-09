import React from 'react';
import { ArrowUpRight } from 'lucide-react';
import { AWSIcon } from '../components/icons/AWSIcons';
import { useDiagramStore } from '../diagram/store';
import { useRequirementsStore } from '../requirements/store';
import { MONO_LABEL } from './Popover';
import { openRightTab, useUi } from './uiStore';

/** The bottom bar over the canvas: what is selected, with a way into its properties. Appears only when exactly one component is selected. */
export const NodeBar: React.FC = () => {
  const selectedIds = useDiagramStore((s) => s.selectedNodeIds);
  const node = useDiagramStore((s) => (s.selectedNodeIds.length === 1 ? s.nodes.find((n) => n.id === s.selectedNodeIds[0]) : undefined));
  const requirements = useRequirementsStore((s) => s.requirements);
  const delivers = React.useMemo(() => requirements.filter((r) => node && r.nodeIds.includes(node.id)), [requirements, node]);
  if (selectedIds.length !== 1 || !node) return null;
  const { label, type, awsIcon, subType, group, description } = node.data;
  return (
    <div className="absolute left-5 bottom-5 z-20 max-w-[min(560px,calc(100%-2.5rem))] flex items-center gap-4 pl-3 pr-4 h-14 rounded-xl border border-line bg-surface shadow-[0_4px_18px_rgba(38,37,30,0.06)] animate-fade-in">
      <span className="w-9 h-9 rounded-lg bg-soft border border-line flex items-center justify-center flex-shrink-0"><AWSIcon name={awsIcon} type={type} size={22} /></span>
      <div className="min-w-0">
        <div className="text-[14px] font-semibold text-ink truncate leading-tight">{label}</div>
        <div className={`${MONO_LABEL} truncate mt-0.5`}>{[subType ?? type, group].filter(Boolean).join(' · ')}</div>
      </div>
      {delivers.length > 0 && (
        <button onClick={() => openRightTab('requirements')} title={delivers.map((r) => r.title).join('\n')} className="flex-shrink-0 h-6 px-2 rounded-md bg-blue-tint text-blue text-[11.5px] font-medium whitespace-nowrap">
          {delivers.length} requirement{delivers.length === 1 ? '' : 's'}
        </button>
      )}
      {description && <div className="hidden md:block min-w-0 flex-1 pl-4 border-l border-fill text-[12.5px] text-body truncate">{description}</div>}
      <button onClick={() => useUi.getState().set({ editingNodeId: node.id })} className="ml-auto flex items-center gap-1 text-[13px] font-medium text-primary hover:text-primary-hover whitespace-nowrap">
        Edit properties <ArrowUpRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};

/** The thin strip under the canvas: how big the diagram is, and the gestures that are easy to miss. */
export const StatusFooter: React.FC = () => {
  const nodes = useDiagramStore((s) => s.nodes.length);
  const edges = useDiagramStore((s) => s.edges.length);
  return (
    <div className="h-8 flex-shrink-0 flex items-center justify-between gap-4 px-6 border-t border-line bg-surface text-[12px] text-muted overflow-hidden">
      <span className="flex items-center gap-2 whitespace-nowrap">
        <span className="w-1.5 h-1.5 rounded-full bg-success" />
        {nodes} component{nodes === 1 ? '' : 's'} · {edges} connection{edges === 1 ? '' : 's'}
      </span>
      <span className="hidden md:flex items-center gap-3 whitespace-nowrap">
        <span>Space to pan</span>
        <span aria-hidden>·</span>
        <span>Scroll to zoom</span>
        <span aria-hidden>·</span>
        <span>Delete removes the selection</span>
      </span>
    </div>
  );
};
