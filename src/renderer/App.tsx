import { useEffect } from 'react';
import { ChangesPanel } from './components/ChangesPanel';
import { ChatView } from './components/ChatView';
import { Header } from './components/Header';
import { SettingsModal } from './components/Settings';
import { Sidebar } from './components/Sidebar';
import { boot, getState, newChat, openSettings, updateSettings, useStore } from './store';

export function App() {
  const ready = useStore((s) => s.ready);
  const changesOpen = useStore((s) => s.changesOpen);
  const toast = useStore((s) => s.toast);

  useEffect(() => {
    void boot();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 'n') {
        e.preventDefault();
        newChat(null);
      } else if (k === ',') {
        e.preventDefault();
        openSettings();
      } else if (k === 'b') {
        e.preventDefault();
        void updateSettings({ sidebarCollapsed: !getState().settings?.sidebarCollapsed });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!ready) return <div className="h-full bg-bg" />;
  return (
    <div className="flex h-full">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        <Header />
        <div className="flex min-h-0 flex-1">
          <ChatView />
          {changesOpen && <ChangesPanel />}
        </div>
      </main>
      <SettingsModal />
      {toast && (
        <div role="status" className="fade-in fixed bottom-6 left-1/2 z-[60] max-w-[560px] -translate-x-1/2 rounded-xl bg-fg px-4 py-2.5 text-[13.5px] text-bg shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}

