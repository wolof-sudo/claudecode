// Router for the Claude Code sections in Settings (kept here so Settings.tsx
// only needs a few lines to host them).
import { DiagnosticsSection } from './DiagnosticsSection';
import { DocsSection } from './DocsSection';
import { HooksSection } from './HooksSection';
import { McpSection } from './McpSection';
import { PluginsSection } from './PluginsSection';

export type ExtensionSectionId = 'plugins' | 'mcp' | 'skills' | 'agents' | 'commands' | 'hooks' | 'diagnostics';

const IDS = new Set<string>(['plugins', 'mcp', 'skills', 'agents', 'commands', 'hooks', 'diagnostics']);
export const isExtensionSection = (s: string): s is ExtensionSectionId => IDS.has(s);

export const EXTENSION_TITLES: Record<ExtensionSectionId, [string, string]> = {
  plugins: [
    'Plugins',
    'Plugins bundle skills, agents, slash commands, hooks and MCP servers. Atelier uses Claude Code’s own plugin manager. Every install needs your confirmation, and a command a marketplace wants to run is shown to you first.',
  ],
  mcp: ['MCP servers', 'Tools and data sources Claude Code connects to over the Model Context Protocol: local programs (stdio) or remote servers (HTTP, SSE).'],
  skills: ['Skills', 'Instructions and scripts Claude loads on its own when a task matches. Global skills live in your user folder, project skills in the project’s .claude folder.'],
  agents: ['Agents', 'Subagents with their own system prompt, tools and model. Claude hands matching tasks to them, or you ask for one by name.'],
  commands: ['Slash commands', 'Prompts you start with /name in a chat. Type / in the message box to see everything Claude Code offers, including commands from plugins.'],
  hooks: ['Hooks', 'Commands Claude Code runs automatically on events, for example a formatter after every edit.'],
  diagnostics: ['Diagnostics', 'What Claude Code reported while Atelier was running: hook runs, MCP connection problems, plugin errors and trust decisions.'],
};

export function ExtensionSection({ id }: { id: ExtensionSectionId }) {
  switch (id) {
    case 'plugins':
      return <PluginsSection />;
    case 'mcp':
      return <McpSection />;
    case 'skills':
      return <DocsSection key="skill" kind="skill" />;
    case 'agents':
      return <DocsSection key="agent" kind="agent" />;
    case 'commands':
      return <DocsSection key="command" kind="command" />;
    case 'hooks':
      return <HooksSection />;
    case 'diagnostics':
      return <DiagnosticsSection />;
  }
}
