'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import {
  Send,
  Copy,
  Check,
  FileText,
  Sparkles,
  Layers,
  GitBranch,
  MessageSquareDashed,
} from 'lucide-react';
import { Tooltip } from './ui/tooltip';

interface CitationSource {
  documentId: string;
  filename: string;
  chunkIndex: number;
  score: number;
}

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  isStreaming?: boolean;
  citations?: CitationSource[];
}

/* ── Copy button ── */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <button
      onClick={copy}
      title="Copy code"
      className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-border)] hover:text-[var(--color-text)]"
    >
      {copied ? <Check className="h-3 w-3 text-[var(--color-success)]" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied!' : 'Copy'}
    </button>
  );
}

/* ── Code block with language badge + copy ── */
function CodeBlock({ language, children }: { language?: string; children: string }) {
  return (
    <div className="my-3 overflow-hidden rounded-lg border border-[var(--color-border)]">
      <div className="flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5">
        <span className="font-mono text-[10px] text-[var(--color-text-muted)]">
          {language ?? 'code'}
        </span>
        <CopyButton text={children} />
      </div>
      <pre className="overflow-x-auto bg-[var(--color-surface-2)] px-4 py-3 text-xs font-mono leading-relaxed text-[var(--color-text)]">
        <code>{children}</code>
      </pre>
    </div>
  );
}

/* ── Markdown renderer (assistant messages only) ── */
function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="md-content">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code({ className, children, ...props }) {
            const match = /language-(\w+)/.exec(className || '');
            const isBlock = !!match;
            if (isBlock) {
              return (
                <CodeBlock language={match[1]}>
                  {String(children).replace(/\n$/, '')}
                </CodeBlock>
              );
            }
            return (
              <code className={className} {...props}>
                {children}
              </code>
            );
          },
          pre({ children }) {
            return <>{children}</>;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

/* ── Citation chips with stagger animation ── */
function CitationChips({ citations }: { citations: CitationSource[] }) {
  const seen = new Set<string>();
  const unique = citations.filter((c) => {
    if (seen.has(c.documentId)) return false;
    seen.add(c.documentId);
    return true;
  });

  return (
    <motion.div
      className="mt-2.5 flex flex-wrap gap-1.5"
      initial="hidden"
      animate="visible"
      variants={{ visible: { transition: { staggerChildren: 0.06 } } }}
    >
      {unique.map((c) => (
        <motion.span
          key={c.documentId}
          variants={{ hidden: { opacity: 0, scale: 0.85 }, visible: { opacity: 1, scale: 1 } }}
          title={`${c.filename} — relevance ${(c.score * 100).toFixed(0)}%`}
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-[10px] text-[var(--color-text-muted)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
        >
          <FileText className="h-2.5 w-2.5 shrink-0 text-[var(--color-accent)]" />
          <span className="max-w-[120px] truncate font-medium">{c.filename}</span>
          <span className="rounded-full bg-[var(--color-accent-dim)] px-1 text-[var(--color-accent)]">
            {(c.score * 100).toFixed(0)}%
          </span>
        </motion.span>
      ))}
    </motion.div>
  );
}

/* ── Message bubble with entrance animation ── */
function MessageBubble({ message }: { message: Message }) {
  const isUser = message.role === 'user';
  const [showCopy, setShowCopy] = useState(false);

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
      className={`group flex ${isUser ? 'justify-end' : 'justify-start'}`}
      onMouseEnter={() => setShowCopy(true)}
      onMouseLeave={() => setShowCopy(false)}
    >
      <div className="relative max-w-[85%]">
        <div
          className={`rounded-2xl px-4 py-2.5 ${
            isUser
              ? 'bg-[var(--color-accent)] text-white rounded-br-sm'
              : 'bg-[var(--color-surface)] text-[var(--color-text)] rounded-bl-sm border border-[var(--color-border)]'
          }`}
        >
          {isUser ? (
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
              {message.content}
            </p>
          ) : (
            <>
              {message.isStreaming ? (
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--color-text)]">
                  {message.content}
                  <span className="ml-1 inline-block h-3.5 w-0.5 animate-pulse rounded-full bg-[var(--color-accent)] opacity-80" />
                </p>
              ) : (
                <MarkdownContent content={message.content} />
              )}
            </>
          )}
        </div>

        {/* Copy message button (appears on hover, non-streaming only) */}
        <AnimatePresence>
          {!message.isStreaming && showCopy && (
            <motion.div
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              transition={{ duration: 0.12 }}
              className={`absolute top-1 flex items-center ${
                isUser ? 'right-full mr-1.5' : 'left-full ml-1.5'
              }`}
            >
              <button
                onClick={() => {
                  navigator.clipboard.writeText(message.content);
                  toast.success('Copied to clipboard');
                }}
                title="Copy message"
                className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-1 text-[var(--color-text-muted)] shadow-sm transition-colors hover:text-[var(--color-text)]"
              >
                <Copy className="h-3 w-3" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Citation chips */}
        {!isUser && !message.isStreaming && message.citations && message.citations.length > 0 && (
          <CitationChips citations={message.citations} />
        )}
      </div>
    </motion.div>
  );
}

/* ── Toggle pill with Tooltip ── */
function TogglePill({
  active,
  onClick,
  icon,
  label,
  tooltipContent,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  tooltipContent: string;
}) {
  return (
    <Tooltip content={tooltipContent} side="top" delayDuration={400}>
      <button
        onClick={onClick}
        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-medium transition-all ${
          active
            ? 'bg-[var(--color-accent)] text-white shadow-sm shadow-[var(--color-accent-dim)]'
            : 'border border-[var(--color-border)] text-[var(--color-text-muted)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]'
        }`}
      >
        {icon}
        {label}
      </button>
    </Tooltip>
  );
}

/* ── Empty state with float animation ── */
function EmptyState() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <motion.div
        animate={{ y: [0, -6, 0] }}
        transition={{ duration: 3, repeat: Infinity, ease: 'easeInOut' }}
        className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--color-surface)] border border-[var(--color-border)]"
      >
        <MessageSquareDashed className="h-7 w-7 text-[var(--color-text-muted)]" />
      </motion.div>
      <div>
        <p className="text-sm font-semibold text-[var(--color-text)]">Ask anything about your documents</p>
        <p className="mt-1 text-xs text-[var(--color-text-muted)]">
          Upload a document on the left, then start a conversation here
        </p>
      </div>
      <motion.div
        className="mt-1 flex flex-wrap justify-center gap-2"
        initial="hidden"
        animate="visible"
        variants={{ visible: { transition: { staggerChildren: 0.1, delayChildren: 0.2 } } }}
      >
        {['Summarise the key points', 'What are the main conclusions?', 'Compare these documents'].map((s) => (
          <motion.span
            key={s}
            variants={{ hidden: { opacity: 0, y: 6 }, visible: { opacity: 1, y: 0 } }}
            className="rounded-full border border-[var(--color-border)] px-3 py-1 text-[10px] text-[var(--color-text-muted)]"
          >
            {s}
          </motion.span>
        ))}
      </motion.div>
    </div>
  );
}

/* ── Main component ── */
interface ChatWindowProps {
  conversationId: string | null;
  onConversationCreated: (id: string) => void;
  collectionId: string | null;
}

export function ChatWindow({ conversationId, onConversationCreated, collectionId }: ChatWindowProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [query, setQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [useHyde, setUseHyde] = useState(false);
  const [useDecomposition, setUseDecomposition] = useState(false);
  const [useParentChild, setUseParentChild] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!conversationId) {
      setMessages([]);
      return;
    }
    fetch(`/api/conversations/${conversationId}`)
      .then((r) => r.json())
      .then((data: { messages?: Array<{ id: string; role: 'user' | 'assistant'; content: string }> }) => {
        if (data.messages) {
          setMessages(data.messages.map((m) => ({ id: m.id, role: m.role, content: m.content })));
        }
      })
      .catch(() => {});
  }, [conversationId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const sendMessage = useCallback(async () => {
    const text = query.trim();
    if (!text || isLoading) return;

    const userMsg: Message = { id: crypto.randomUUID(), role: 'user', content: text };
    const assistantId = crypto.randomUUID();
    const assistantMsg: Message = { id: assistantId, role: 'assistant', content: '', isStreaming: true };

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setQuery('');
    setIsLoading(true);

    try {
      const body: Record<string, unknown> = { query: text };
      if (conversationId) body.conversationId = conversationId;
      if (collectionId) body.collectionId = collectionId;
      if (useHyde) body.useHyde = true;
      if (useDecomposition) body.useDecomposition = true;
      if (useParentChild) body.useParentChild = true;

      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!res.ok || !res.body) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error ?? `HTTP ${res.status}`);
      }

      const latency = res.headers.get('X-Pipeline-Latency-Ms');
      if (latency) console.info(`[chat] Pipeline latency: ${latency}ms`);

      const newConvId = res.headers.get('X-Conversation-Id');
      if (newConvId && !conversationId) onConversationCreated(newConvId);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let pendingCitations: CitationSource[] | undefined;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6);
          if (data === '[DONE]') continue;

          if (data.startsWith('{')) {
            try {
              const parsed = JSON.parse(data) as { _type?: string; sources?: CitationSource[] };
              if (parsed._type === 'citations' && parsed.sources) pendingCitations = parsed.sources;
            } catch { /* skip malformed */ }
            continue;
          }

          setMessages((prev) =>
            prev.map((m) => m.id === assistantId ? { ...m, content: m.content + data } : m),
          );
        }
      }

      if (pendingCitations) {
        const citations = pendingCitations;
        setMessages((prev) =>
          prev.map((m) => m.id === assistantId ? { ...m, citations } : m),
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      toast.error('Chat error', { description: msg });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId ? { ...m, content: `Error: ${msg}` } : m,
        ),
      );
    } finally {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, isStreaming: false } : m)),
      );
      setIsLoading(false);
      inputRef.current?.focus();
    }
  }, [query, isLoading, conversationId, collectionId, useHyde, useDecomposition, useParentChild, onConversationCreated]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const activeModesCount = [useHyde, useDecomposition, useParentChild].filter(Boolean).length;

  return (
    <div className="flex h-full flex-col bg-[var(--color-bg)]">
      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
        {messages.length === 0 ? (
          <EmptyState />
        ) : (
          messages.map((msg) => <MessageBubble key={msg.id} message={msg} />)
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input area */}
      <div className="border-t border-[var(--color-border)] bg-[var(--color-surface)] p-3.5">
        {/* Retrieval mode toggles */}
        <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
          <TogglePill
            active={useHyde}
            onClick={() => setUseHyde((v) => !v)}
            icon={<Sparkles className="h-2.5 w-2.5" />}
            label="HyDE"
            tooltipContent="Hypothetical Document Embeddings — better recall on abstract questions"
          />
          <TogglePill
            active={useDecomposition}
            onClick={() => setUseDecomposition((v) => !v)}
            icon={<GitBranch className="h-2.5 w-2.5" />}
            label="Decompose"
            tooltipContent="Query decomposition — breaks complex multi-hop questions into parallel sub-queries"
          />
          <TogglePill
            active={useParentChild}
            onClick={() => setUseParentChild((v) => !v)}
            icon={<Layers className="h-2.5 w-2.5" />}
            label="Parent chunks"
            tooltipContent="Small-to-big retrieval — expands matched child chunks to larger parent context windows"
          />
          {activeModesCount > 0 && (
            <motion.span
              initial={{ opacity: 0, x: -4 }}
              animate={{ opacity: 1, x: 0 }}
              className="ml-1 text-[10px] text-[var(--color-text-muted)]"
            >
              {activeModesCount} mode{activeModesCount > 1 ? 's' : ''} active
            </motion.span>
          )}
        </div>

        {/* Text input */}
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask a question… (Enter to send, Shift+Enter for newline)"
            rows={2}
            disabled={isLoading}
            className="flex-1 resize-none rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3.5 py-2.5 text-sm text-[var(--color-text)] placeholder-[var(--color-text-muted)] outline-none transition-colors focus:border-[var(--color-accent)] disabled:opacity-50"
          />
          <button
            onClick={sendMessage}
            disabled={isLoading || !query.trim()}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--color-accent)] text-white shadow-sm transition-all hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-1.5 text-[10px] text-[var(--color-text-muted)]">
          Answers grounded in your uploaded documents · Hybrid retrieval · Source citations
        </p>
      </div>
    </div>
  );
}
