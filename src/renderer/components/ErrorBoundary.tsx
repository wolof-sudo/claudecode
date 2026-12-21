import { Component, type ReactNode } from 'react';
import { MascotEmpty } from './mascot/MascotParts';
import { Button } from './ui';

/** Shown instead of an empty window when the interface cannot start or a component throws. */
export function CrashScreen({ title, message }: { title: string; message: string }) {
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center bg-bg px-6">
      <MascotEmpty state="error" title={title}>
        <p className="whitespace-pre-wrap break-words">{message}</p>
        <p className="mt-2">Your chats are saved. Claude keeps working while you reload.</p>
      </MascotEmpty>
      <Button variant="primary" onClick={() => location.reload()}>
        Reload Atelier
      </Button>
    </div>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return <CrashScreen title="Something in the interface broke" message={this.state.error.message} />;
  }
}
