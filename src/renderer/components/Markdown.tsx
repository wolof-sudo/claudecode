import { Check, Copy } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { api } from '../api';

export function CopyButton({ text, label = 'Copy', className = '' }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[12px] text-muted transition-colors hover:bg-hover hover:text-fg ${className}`}
      aria-label={label}
      title={label}
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
      <span>{done ? 'Copied' : label}</span>
    </button>
  );
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) return textOf((node as { props: { children?: ReactNode } }).props.children);
  return '';
}

const components: Components = {
  pre({ children }) {
    const child = Array.isArray(children) ? children[0] : children;
    const className = (child as { props?: { className?: string } })?.props?.className ?? '';
    const lang = /language-([\w-]+)/.exec(className)?.[1];
    const code = textOf(children).replace(/\n$/, '');
    return (
      <div className="group my-3 overflow-hidden rounded-xl border border-line bg-code">
        <div className="flex h-8 items-center justify-between border-b border-line px-3">
          <span className="font-mono text-[11.5px] text-faint">{lang ?? 'text'}</span>
          <CopyButton text={code} />
        </div>
        <pre className="scroll-thin overflow-x-auto px-4 py-3">{children}</pre>
      </div>
    );
  },
  a({ href, children }) {
    return (
      <a
        href={href}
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

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-chat">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
