import { useEffect } from 'react';
import { ChangesPanel } from './components/ChangesPanel';
import { ChatView } from './components/ChatView';
import { CommandPalette } from './components/CommandPalette';
import { CrashScreen } from './components/ErrorBoundary';
import { Header } from './components/Header';
import { ConfirmHost, ToastHost } from './components/Overlays';
import { SettingsModal } from './components/Settings';
import { Sidebar } from './components/Sidebar';
import { BootMascot } from './components/mascot/MascotParts';
import { TooltipLayer } from './components/ui';
import { boot, getState, newChat, openPalette, openSettings, updateSettings, useStore } from './store';

export function App() {
  const ready = useStore((s) => s.ready);
  const bootError = useStore((s) => s.bootError);
  const changesOpen = useStore((s) => s.changesOpen);

  useEffect(() => {
    void boot();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'n' && !e.shiftKey) {
        e.preventDefault();
        newChat(null);
      } else if (k === ',') {
        e.preventDefault();
        openSettings();
      } else if (k === 'b') {
        e.preventDefault();
        void updateSettings({ sidebarCollapsed: !getState().settings?.sidebarCollapsed });
      } else if (k === 'k' || (k === 'p' && e.shiftKey)) {
        e.preventDefault();
        openPalette(!getState().paletteOpen);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (bootError) return <CrashScreen title="Atelier could not load your data" message={bootError} />;
  if (!ready) return <BootMascot />;
  return (
    <div className="flex h-full bg-chrome">
      <Sidebar />
      <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
        <Header />
        <div className="relative flex min-h-0 flex-1">
          <ChatView />
          {changesOpen && <ChangesPanel />}
        </div>
      </main>
      <SettingsModal />
      <CommandPalette />
      <ConfirmHost />
      <ToastHost />
      <TooltipLayer />
    </div>
  );
}
