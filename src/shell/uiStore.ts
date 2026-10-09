import { create } from 'zustand';

export type Tool = 'pan' | 'select' | 'text';
export type RightTab = 'chat' | 'components' | 'requirements';
/** The page: all workspaces (landing), one workspace's projects, one project's diagrams, or the editor of the open diagram. */
export type View = 'dashboard' | 'workspace' | 'project' | 'editor';

/** View-only state of the shell (never saved, never sent to the server). */
interface UiState {
  /** Pan (default): drag on empty canvas moves the view. Select: drag draws a selection box. Text: click the canvas to drop a note. */
  tool: Tool;
  paletteOpen: boolean;
  /** The "Version history" section of the left column is expanded. */
  versionsOpen: boolean;
  /** Narrow screens: the left column and the right panel slide over the canvas instead of sitting beside it. */
  navOpen: boolean;
  chatOpen: boolean;
  /** Which tab of the right panel is showing. */
  rightTab: RightTab;
  view: View;
  /** The workspace whose settings dialog is open. */
  workspaceSettingsId: string | null;
  /** The node whose properties dialog is open. */
  editingNodeId: string | null;
  /** The canvas note whose text is being typed. */
  editingNoteId: string | null;
  /** The group whose name is being typed (its full path), and the one selected on the canvas. */
  editingGroupPath: string | null;
  selectedGroupPath: string | null;
  /** The connection whose text is being typed. */
  editingEdgeId: string | null;
  helpOpen: boolean;
  /** Dragging a component snaps to the edges and middles of the others and shows guide lines (on by default; hold Alt to skip it once). */
  snap: boolean;
  /** The popup listing earlier chats about this diagram. */
  historyOpen: boolean;
  settingsOpen: boolean;
  set(patch: Partial<Omit<UiState, 'set'>>): void;
}

const SNAP_KEY = 'tinker_snap';
const readSnap = (): boolean => {
  try {
    return localStorage.getItem(SNAP_KEY) !== 'off';
  } catch {
    return true;
  }
};
export const saveSnap = (on: boolean): void => {
  try {
    localStorage.setItem(SNAP_KEY, on ? 'on' : 'off');
  } catch {
    /* storage unavailable: it applies for this visit only */
  }
};

export const useUi = create<UiState>((set) => ({
  tool: 'pan',
  paletteOpen: false,
  versionsOpen: false,
  navOpen: false,
  chatOpen: false,
  rightTab: 'chat',
  view: 'dashboard',
  workspaceSettingsId: null,
  editingNodeId: null,
  editingNoteId: null,
  editingGroupPath: null,
  selectedGroupPath: null,
  editingEdgeId: null,
  helpOpen: false,
  snap: readSnap(),
  historyOpen: false,
  settingsOpen: false,
  set: (patch) => set(patch),
}));

/** Show the right panel on a tab, also on narrow screens where it is a drawer. */
export function openRightTab(tab: RightTab): void {
  useUi.getState().set({ rightTab: tab, chatOpen: true });
}
