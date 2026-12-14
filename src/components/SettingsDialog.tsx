import React, { useEffect, useRef, useState } from 'react';
import { Monitor, Moon, Palette, SlidersHorizontal, Sun, User, X } from 'lucide-react';
import { removeAvatar, uploadAvatar } from '../profile/avatar';
import { useTheme, type ThemeChoice } from '../theme/theme';
import { useSpeechSettings, type ReplyVoice } from '../voice/speech';
import { useSound } from '../sound/uiSound';
import { useWorkspaceStore } from '../workspace/workspaceStore';
import { Avatar } from '../shell/TopBar';
import { useUi } from '../shell/uiStore';

type Section = 'profile' | 'appearance' | 'preferences';
const SECTIONS: Array<{ id: Section; label: string; icon: React.ReactNode }> = [
  { id: 'profile', label: 'Profile', icon: <User className="w-4 h-4" /> },
  { id: 'appearance', label: 'Appearance', icon: <Palette className="w-4 h-4" /> },
  { id: 'preferences', label: 'Preferences', icon: <SlidersHorizontal className="w-4 h-4" /> },
];

const GHOST = 'h-9 px-3.5 rounded-lg text-[13px] font-medium border border-line text-ink hover:bg-canvas disabled:opacity-40';

type Result = { ok: boolean; text: string } | null;
const Note: React.FC<{ result: Result }> = ({ result }) =>
  result ? (
    <p role={result.ok ? 'status' : 'alert'} className={`text-[12.5px] ${result.ok ? 'text-body' : 'text-danger'}`}>
      {result.text}
    </p>
  ) : null;

/** Run a change, showing its outcome in plain words. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setResult(null);
    try {
      setResult({ ok: true, text: await fn() });
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : 'Something went wrong.' });
    } finally {
      setBusy(false);
    }
  };
  return { busy, result, run };
}

const Row: React.FC<{ title: string; hint?: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <section className="py-4 border-b border-line last:border-0">
    <h3 className="text-[13.5px] font-semibold text-ink">{title}</h3>
    {hint && <p className="text-[12.5px] text-muted mt-0.5 mb-3">{hint}</p>}
    <div className={hint ? '' : 'mt-3'}>{children}</div>
  </section>
);

const Profile: React.FC = () => {
  const user = useWorkspaceStore((s) => s.user);
  const picture = useAction();
  const file = useRef<HTMLInputElement>(null);
  return (
    <Row title="Profile picture" hint="A PNG, JPEG or WebP picture. It is cropped to a square and shrunk before it is saved.">
      <div className="flex items-center gap-4">
        <Avatar size={64} />
        <div className="flex gap-2">
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              e.target.value = '';
              if (chosen) void picture.run(async () => (await uploadAvatar(chosen), 'Picture saved.'));
            }}
          />
          <button className={GHOST} disabled={picture.busy} onClick={() => file.current?.click()}>
            Upload
          </button>
          {user?.avatarUpdatedAt && (
            <button className={GHOST} disabled={picture.busy} onClick={() => void picture.run(async () => (await removeAvatar(), 'Picture removed.'))}>
              Remove
            </button>
          )}
        </div>
      </div>
      <div className="mt-2">
        <Note result={picture.result} />
      </div>
    </Row>
  );
};

const THEMES: Array<{ id: ThemeChoice; label: string; icon: React.ReactNode }> = [
  { id: 'light', label: 'Light', icon: <Sun className="w-4 h-4" /> },
  { id: 'dark', label: 'Dark', icon: <Moon className="w-4 h-4" /> },
  { id: 'system', label: 'System', icon: <Monitor className="w-4 h-4" /> },
];

const Appearance: React.FC = () => {
  const choice = useTheme((s) => s.choice);
  const setChoice = useTheme((s) => s.setChoice);
  return (
    <Row title="Theme" hint="System follows the light or dark setting of your device. Exported pictures always match what you see.">
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-2">
        {THEMES.map((t) => (
          <button
            key={t.id}
            role="radio"
            aria-checked={choice === t.id}
            onClick={() => setChoice(t.id)}
            className={`h-16 rounded-lg border text-[13px] flex flex-col items-center justify-center gap-1.5 ${choice === t.id ? 'border-primary bg-canvas text-ink font-medium' : 'border-line text-body hover:bg-canvas'}`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>
    </Row>
  );
};

const VOICES: Array<{ id: ReplyVoice | 'auto'; label: string }> = [
  { id: 'auto', label: 'Automatic (best available voice)' },
  { id: 'browser', label: 'The voice built into this device' },
  { id: 'off', label: 'Off (replies are not read aloud)' },
];

const Preferences: React.FC = () => {
  const saved = useSpeechSettings((s) => s.saved);
  const choose = useSpeechSettings((s) => s.choose);
  const sounds = useSound((s) => s.enabled);
  const setSounds = useSound((s) => s.setEnabled);
  const current = saved === 'browser' || saved === 'off' ? saved : 'auto';
  return (
    <>
    <Row title="Interface sounds" hint="Soft taps and tones as you work: a pop when something is added, a thump when it goes, a tick when a component lines up.">
      <label className="flex items-center gap-2.5 text-[13.5px] text-ink cursor-pointer">
        <input type="checkbox" checked={sounds} onChange={(e) => setSounds(e.target.checked)} />
        Play interface sounds
      </label>
    </Row>
    <Row title="Spoken replies" hint="How tinker reads its answers aloud when you ask it to.">
      <div className="space-y-1.5" role="radiogroup" aria-label="Spoken replies">
        {VOICES.map((v) => (
          <label key={v.id} className="flex items-center gap-2.5 text-[13.5px] text-ink cursor-pointer">
            <input type="radio" name="voice" checked={current === v.id} onChange={() => choose(v.id === 'auto' ? null : v.id)} />
            {v.label}
          </label>
        ))}
      </div>
    </Row>
    </>
  );
};

/** Settings: profile picture, appearance and preferences. */
export const SettingsDialog: React.FC = () => {
  const open = useUi((s) => s.settingsOpen);
  const [section, setSection] = useState<Section>('profile');
  const close = () => useUi.getState().set({ settingsOpen: false });

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && useUi.getState().set({ settingsOpen: false });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4" role="dialog" aria-modal="true" aria-labelledby="settings-title" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="w-full max-w-2xl h-[min(560px,90vh)] rounded-xl bg-surface border border-line shadow-lg text-ink flex flex-col sm:flex-row overflow-hidden select-text">
        <nav className="sm:w-48 flex-shrink-0 flex sm:flex-col gap-1 p-2 sm:p-3 border-b sm:border-b-0 sm:border-r border-line overflow-x-auto" aria-label="Settings sections">
          <h2 id="settings-title" className="hidden sm:block px-2.5 pb-2 text-[15px] font-semibold">
            Settings
          </h2>
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              onClick={() => setSection(s.id)}
              aria-current={section === s.id ? 'page' : undefined}
              className={`flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] whitespace-nowrap text-left ${section === s.id ? 'bg-canvas text-ink font-medium' : 'text-body hover:bg-canvas'}`}
            >
              {s.icon}
              {s.label}
            </button>
          ))}
        </nav>
        <div className="flex-1 min-w-0 overflow-y-auto px-5 py-2 relative">
          <button onClick={close} aria-label="Close settings" className="absolute right-3 top-3 p-1 rounded text-muted hover:text-ink hover:bg-canvas">
            <X className="w-4 h-4" />
          </button>
          {section === 'profile' && <Profile />}
          {section === 'appearance' && <Appearance />}
          {section === 'preferences' && <Preferences />}
        </div>
      </div>
    </div>
  );
};
