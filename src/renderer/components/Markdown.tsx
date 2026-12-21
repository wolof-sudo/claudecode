import { Check, Copy, WrapText } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { api } from '../api';
import { cx } from './ui';

export function CopyButton({ text, label = 'Copy', compact = false, className = '' }: { text: string; label?: string; compact?: boolean; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
      className={cx(
        'inline-flex h-7 items-center gap-1.5 rounded-sm text-xs text-muted transition-colors duration-100 hover:bg-hover hover:text-fg active:bg-press',
        compact ? 'w-7 justify-center' : 'px-2',
        className,
      )}
      aria-label={done ? 'Copied' : label}
      data-tip={compact ? (done ? 'Copied' : label) : undefined}
    >
      <span className="relative flex h-[13px] w-[13px] items-center justify-center">
        <Copy size={13} className={cx('absolute transition-[opacity,transform] duration-150', done ? 'scale-50 opacity-0' : 'opacity-100')} />
        <Check size={13} className={cx('absolute text-accent transition-[opacity,transform] duration-150', done ? 'opacity-100' : 'scale-50 opacity-0')} />
      </span>
      {!compact && <span>{done ? 'Copied' : label}</span>}
    </button>
  );
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) return textOf((node as { props: { children?: ReactNode } }).props.children);
  return '';
}

const LANG_NAMES: Record<string, string> = {
  js: 'JavaScript',
  javascript: 'JavaScript',
  jsx: 'JSX',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  py: 'Python',
  python: 'Python',
  sh: 'Shell',
  bash: 'Bash',
  shell: 'Shell',
  powershell: 'PowerShell',
  ps1: 'PowerShell',
  json: 'JSON',
  html: 'HTML',
  css: 'CSS',
  sql: 'SQL',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  csharp: 'C#',
  cs: 'C#',
  cpp: 'C++',
  c: 'C',
  yaml: 'YAML',
  yml: 'YAML',
  md: 'Markdown',
  markdown: 'Markdown',
  diff: 'Diff',
  xml: 'XML',
  toml: 'TOML',
};

function CodeBlock({ lang, code, children }: { lang?: string; code: string; children: ReactNode }) {
  const [wrap, setWrap] = useState(false);
  const lines = code.split('\n').length;
  return (
    <div className="group/code my-4 overflow-hidden rounded-lg bg-code shadow-[inset_0_0_0_1px_var(--line)]">
      <div className="flex h-8 items-center gap-1 pl-3.5 pr-1">
        <span className="text-xs text-faint">{lang ? (LANG_NAMES[lang.toLowerCase()] ?? lang) : 'Plain text'}</span>
        <div className="flex-1" />
        <span className="flex items-center opacity-0 transition-opacity duration-150 group-hover/code:opacity-100 group-focus-within/code:opacity-100">
          {lines > 1 && (
            <button
              type="button"
              aria-pressed={wrap}
              aria-label="Wrap lines"
              data-tip={wrap ? 'Don’t wrap lines' : 'Wrap lines'}
              onClick={() => setWrap((w) => !w)}
              className={cx('flex h-7 w-7 items-center justify-center rounded-sm transition-colors hover:bg-hover hover:text-fg', wrap ? 'text-fg' : 'text-muted')}
            >
              <WrapText size={13} />
            </button>
          )}
        </span>
        <CopyButton text={code} />
      </div>
      <pre className={cx('scroll-thin overflow-x-auto px-4 pb-3.5 pt-0.5', wrap && 'whitespace-pre-wrap break-words [&_code]:whitespace-pre-wrap')}>{children}</pre>
    </div>
  );
}

const components: Components = {
  pre({ children }) {
    const child = Array.isArray(children) ? children[0] : children;
    const className = (child as { props?: { className?: string } })?.props?.className ?? '';
    const lang = /language-([\w-]+)/.exec(className)?.[1];
    const code = textOf(children).replace(/\n$/, '');
    return (
      <CodeBlock lang={lang} code={code}>
        {children}
      </CodeBlock>
    );
  },
  a({ href, children }) {
    return (
      <a
        href={href}
        title={href}
        onClick={(e) => {
          e.preventDefault();
          if (href && /^https:\/\//i.test(href)) void api.openExternal(href);
        }}
      >
        {children}
      </a>
    );
  },
  img({ alt }) {
    // Remote images are blocked by the CSP; show the alt text instead.
    return <span className="text-muted">[{alt || 'image'}]</span>;
  },
};

export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <div className={cx('prose-chat', streaming && 'streaming')}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
