import React from 'react';
import { ClipboardList, Shapes, X } from 'lucide-react';
import { useWorkspaceStore } from '../workspace/workspaceStore';
import { TinkerLogo } from '../components/TinkerLogo';
import { ChatBody } from './ChatPanel';
import { ComponentsPanel } from './ComponentsPanel';
import { RequirementsPanel } from './RequirementsPanel';
import { useRequirementChecks, useRequirementsStore } from '../requirements/store';
import { useUi, type RightTab } from './uiStore';

const Tab: React.FC<{ id: RightTab; active: RightTab; children: React.ReactNode }> = ({ id, active, children }) => (
  <button
    role="tab"
    aria-selected={id === active}
    onClick={() => useUi.getState().set({ rightTab: id })}
    className={`flex items-center gap-1.5 px-0.5 h-full text-[13.5px] font-medium border-b-2 -mb-px transition-colors ${id === active ? 'text-ink border-primary' : 'text-muted border-transparent hover:text-ink'}`}
  >
    {children}
  </button>
);

/** The right column: "Tinker" (the conversation) and "Components" (things to drag onto the canvas). */
export const RightPanel: React.FC<{ overlay?: boolean }> = ({ overlay = false }) => {
  const tab = useUi((s) => s.rightTab);
  const modelAvailable = useWorkspaceStore((s) => s.features.aiModel);
  const requirementCount = useRequirementsStore((s) => s.requirements.length);
  const open = useRequirementChecks().filter((c) => c.status === 'GAP' || c.status === 'AT_RISK').length;
  return (
    <aside aria-label="Tinker" className="h-full w-[392px] max-w-full flex-shrink-0 flex flex-col bg-surface border-l border-line">
      <div role="tablist" className="h-12 flex-shrink-0 flex items-stretch justify-between pl-4 pr-2 border-b border-line">
        <div className="flex items-stretch gap-4">
          <Tab id="chat" active={tab}>
            <TinkerLogo size={18} /> tinker
            <span title={modelAvailable ? 'AI is on' : 'Plain commands only (no AI model on this server)'} className={`w-1.5 h-1.5 rounded-full ${modelAvailable ? 'bg-success' : 'bg-faint'}`} />
          </Tab>
          <Tab id="components" active={tab}>
            <Shapes className="w-4 h-4" /> Components
          </Tab>
          <Tab id="requirements" active={tab}>
            <ClipboardList className="w-4 h-4" /> Requirements
            {requirementCount > 0 && (
              <span className={`tabular min-w-[18px] h-[18px] px-1 rounded-full text-[10.5px] leading-[18px] text-center ${open > 0 ? 'bg-amber-tint text-amber' : 'bg-fill text-body'}`} title={open > 0 ? `${open} need attention` : 'All requirements look met'}>
                {open > 0 ? open : requirementCount}
              </span>
            )}
          </Tab>
        </div>
        {overlay && (
          <button onClick={() => useUi.getState().set({ chatOpen: false })} aria-label="Close panel" className="self-center p-2 rounded-lg text-body hover:bg-canvas xl:hidden"><X className="w-[18px] h-[18px]" /></button>
        )}
      </div>
      {tab === 'chat' ? <ChatBody /> : tab === 'components' ? <ComponentsPanel /> : <RequirementsPanel />}
    </aside>
  );
};
