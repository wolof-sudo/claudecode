// What a desktop notification says when Claude finishes or needs an answer while
// Atelier is in the background. No chat content, only what is needed to decide
// whether to switch to the app: notifications can show up on a locked screen.
import type { AgentEvent, PermissionRequest } from '../shared/types.js';

export interface NoticeText {
  conversationId: string;
  title: string;
  body: string;
}

function requestText(r: PermissionRequest): string {
  if (r.kind === 'question') return 'Claude has a question for you.';
  if (r.kind === 'plan') return 'Claude has a plan ready for your approval.';
  if (r.toolName === 'Bash' || r.toolName === 'PowerShell') return 'Claude wants to run a command and needs your OK.';
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(r.toolName)) return 'Claude wants to change a file and needs your OK.';
  return 'Claude needs your OK to continue.';
}

/** null: this event is not worth interrupting the user for. */
export function notificationFor(e: AgentEvent, titleOf: (conversationId: string) => string | undefined): NoticeText | null {
  if (e.kind === 'permission') {
    const id = e.request.conversationId;
    return { conversationId: id, title: titleOf(id) ?? 'Atelier', body: requestText(e.request) };
  }
  if (e.kind === 'turn-end') {
    if (e.message.error === 'Stopped') return null; // the user did that themselves
    return { conversationId: e.conversationId, title: e.conversation.title, body: e.message.error ? 'Claude stopped with an error.' : 'Claude is done.' };
  }
  return null;
}
