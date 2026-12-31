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
import { ChatStreamParser, conversationMarkdown, type CitationSource } from './chat-stream';
import { fetchJson } from './frontend-request';
import { LoadError } from './load-error';
import { Tooltip } from './ui/tooltip';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  isStreaming?: boolean;
  citations?: CitationSource[];
  error?: string;
}

async function copyText(text: string) {
  if (!navigator.clipboard) throw new Error('Clipboard unavailable');
  await navigator.clipboard.writeText(text);
}

/* ── Copy button ── */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    copyText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => toast.error('Could not copy. Select and copy the text manually.'));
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

/* ── Retrieved sources from the stream ── */
function CitationChips({ citations }: { citations: CitationSource[] }) {
  const documents = Array.from(new Map(citations.map((c) => [c.documentId, c])).values());
  return (
    <div className="mt-2.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2 text-xs text-[var(--color-text-muted)]">
      <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Source documents">
        {documents.map((c) => (
          <span key={c.documentId} className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-[var(--color-border)] px-2.5 py-1">
            <FileText className="h-3 w-3 shrink-0 text-[var(--color-accent)]" />
            <span className="break-all font-medium">{c.filename}</span>
          </span>
        ))}
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-[var(--color-accent)]">View {citations.length} retrieved chunk{citations.length === 1 ? '' : 's'}</summary>
      <ul className="mt-2 space-y-1 break-words">
        {citations.map((c, i) => <li key={`${c.documentId}-${c.chunkIndex}-${i}`}>{c.filename} · chunk {c.chunkIndex + 1}</li>)}
      </ul>
      <p className="mt-2">Retrieved context, not a guarantee that every claim is supported.</p>
      </details>
    </div>
  );
}

/* ── Message bubble with entrance animation ── */
function MessageBubble({ message }: { message: Message }) {
  const isUser = message.role === 'user';

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
      className={`group flex ${isUser ? 'justify-end' : 'justify-start'}`}
    >
      <div className="relative min-w-0 max-w-[92%] sm:max-w-[85%]">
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

        {/* Copy remains available to touch and keyboard users. */}
        <AnimatePresence>
          {!message.isStreaming && !!message.content && (
            <motion.div
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              transition={{ duration: 0.12 }}
              className="mt-1 flex justify-end"
            >
              <button
                onClick={() => {
                  copyText(message.content).then(() => toast.success('Copied to clipboard')).catch(() => toast.error('Could not copy. Select and copy the text manually.'));
                }}
                aria-label="Copy message"
                title="Copy message"
                className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-1 text-[var(--color-text-muted)] shadow-sm transition-colors hover:text-[var(--color-text)]"
              >
                <Copy className="h-3 w-3" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {message.error && <p role="alert" className="mt-2 text-xs text-[var(--color-error)]">{message.error} Your question is restored below; retrying sends it again.</p>}
        {/* Citation chips */}
        {!isUser && message.citations && message.citations.length > 0 && (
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
        aria-pressed={active}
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
    <div className="flex h-full min-h-0 min-w-0 flex-col items-center justify-center gap-3 px-8 text-center">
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
          Open Documents & history to upload a file, wait until it is Ready, then ask a question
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
  resetTrigger?: number;
}

interface Capabilities {
  provider: string;
  generationModel: string;
  features: { hyde: boolean; decomposition: boolean; parentChild: boolean; evaluation: boolean };
}

export function ChatWindow({ conversationId, onConversationCreated, collectionId, resetTrigger }: ChatWindowProps) {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [capabilityError, setCapabilityError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetchJson<Capabilities>('/api/capabilities', controller.signal).then(value => {
      if (!value?.features || typeof value.provider !== 'string') throw new Error('Invalid capabilities');
      if (!controller.signal.aborted) setCapabilities(value);
    }).catch(() => { if (!controller.signal.aborted) setCapabilityError(true); });
    return () => controller.abort();
  }, []);
  const [messages, setMessages] = useState<Message[]>([]);
  const [query, setQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [useHyde, setUseHyde] = useState(false);
  const [useDecomposition, setUseDecomposition] = useState(false);
  const [useParentChild, setUseParentChild] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const followBottomRef = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const streamRef = useRef<AbortController | null>(null);
  const createdIdRef = useRef<string | null>(null);
  const sendingRef = useRef(false);
  const lastQuestionRef = useRef('');

  useEffect(() => () => streamRef.current?.abort(), []);
  useEffect(() => {
    // Adopt the id returned by our own stream without reloading its partial history.
    if (conversationId && createdIdRef.current === conversationId) {
      createdIdRef.current = null;
      return;
    }
    createdIdRef.current = null;
    streamRef.current?.abort();
    sendingRef.current = false;
    setIsLoading(false);
    followBottomRef.current = true;
    setMessages([]);
    setQuery('');
    setHistoryError(null);
    setHistoryLoading(!!conversationId);
    if (!conversationId) return;
    const controller = new AbortController();
    fetchJson<{ messages: Message[] }>(`/api/conversations/${conversationId}`, controller.signal)
      .then((data) => {
        if (!Array.isArray(data.messages) || !data.messages.every((m) => m && typeof m.id === 'string' && typeof m.content === 'string' && (m.role === 'user' || m.role === 'assistant'))) throw new Error('Unexpected conversation response.');
        if (!controller.signal.aborted) setMessages(data.messages.map((m) => ({ id: m.id, role: m.role, content: m.content })));
      })
      .catch(() => { if (!controller.signal.aborted) setHistoryError('Could not load this conversation.'); })
      .finally(() => { if (!controller.signal.aborted) setHistoryLoading(false); });
    return () => controller.abort();
  }, [conversationId, historyRevision, resetTrigger]);

  useEffect(() => {
    if (followBottomRef.current) bottomRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [messages]);

  const sendMessage = useCallback(async () => {
    const text = query.trim();
    if (!text || text.length > 2000 || sendingRef.current || historyLoading || historyError) return;
    sendingRef.current = true;
    followBottomRef.current = true;
    lastQuestionRef.current = text;
    const controller = new AbortController();
    streamRef.current = controller;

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
      if (useHyde && capabilities?.features.hyde) body.useHyde = true;
      if (useDecomposition && capabilities?.features.decomposition) body.useDecomposition = true;
      if (useParentChild && capabilities?.features.parentChild) body.useParentChild = true;

      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(typeof errData.error === 'string' ? errData.error : `Chat unavailable (${res.status}). Please try again.`);
      }

      const newConvId = res.headers.get('X-Conversation-Id');
      if (newConvId && !conversationId && !controller.signal.aborted) {
        createdIdRef.current = newConvId;
        onConversationCreated(newConvId);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = new ChatStreamParser();
      const apply = (events: ReturnType<ChatStreamParser['feed']>) => {
        if (controller.signal.aborted) return;
        for (const event of events) {
          if (event.type === 'error') throw new Error(event.message);
          setMessages((prev) => prev.map((m) => m.id !== assistantId ? m : event.type === 'text'
            ? { ...m, content: m.content + event.text }
            : { ...m, citations: event.sources }));
        }
      };
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          apply(parser.feed(decoder.decode(value, { stream: true })));
        }
        apply(parser.feed(decoder.decode(), true));
        if (!parser.done) throw new Error('The response was interrupted. Any partial answer is shown above.');
      } finally {
        reader.releaseLock();
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setQuery(text);
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      toast.error('Chat error', { description: msg });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId ? { ...m, error: msg } : m,
        ),
      );
    } finally {
      if (controller.signal.aborted) return;
      sendingRef.current = false;
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, isStreaming: false } : m)),
      );
      setIsLoading(false);
      inputRef.current?.focus();
    }
  }, [query, historyLoading, historyError, conversationId, collectionId, useHyde, useDecomposition, useParentChild, capabilities, onConversationCreated]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  };

  const activeModesCount = [useHyde, useDecomposition, useParentChild].filter(Boolean).length;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-[var(--color-bg)]">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2 text-xs text-[var(--color-text-muted)]">
        <span role="status">{historyLoading ? 'Loading conversation…' : isLoading ? 'Receiving answer…' : 'Document chat'}</span>
        {isLoading && <button onClick={() => {
          streamRef.current?.abort();
          sendingRef.current = false;
          setIsLoading(false);
          setQuery(lastQuestionRef.current);
          setMessages((prev) => prev.map((m) => m.isStreaming ? { ...m, isStreaming: false, error: 'Response stopped. Partial text may not be saved.' } : m));
        }} className="min-h-11 rounded-md border border-[var(--color-border)] px-3 py-2">Stop response</button>}
        <button disabled={!messages.length || isLoading || historyLoading || !!historyError} onClick={() => {
          const url = URL.createObjectURL(new Blob([conversationMarkdown(messages)], { type: 'text/markdown;charset=utf-8' }));
          const link = document.createElement('a');
          link.href = url; link.download = `nimbus-conversation-${conversationId ?? 'new'}.md`; link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }} className="min-h-11 rounded-md border border-[var(--color-border)] px-3 py-2 text-[var(--color-accent)] disabled:opacity-40">Export Markdown</button>
      </div>
      {/* Messages */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-5 space-y-4" aria-busy={historyLoading} onScroll={(e) => {
        const el = e.currentTarget;
        followBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      }}>
        {historyError ? <LoadError message={historyError} onRetry={() => setHistoryRevision((n) => n + 1)} /> : historyLoading ? <p role="status" className="text-sm text-[var(--color-text-muted)]">Loading messages…</p> : messages.length === 0 ? (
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
          {capabilities?.features.hyde && <TogglePill
            active={useHyde}
            onClick={() => setUseHyde((v) => !v)}
            icon={<Sparkles className="h-2.5 w-2.5" />}
            label="HyDE"
            tooltipContent="Hypothetical Document Embeddings — better recall on abstract questions"
          />}
          {capabilities?.features.decomposition && <TogglePill
            active={useDecomposition}
            onClick={() => setUseDecomposition((v) => !v)}
            icon={<GitBranch className="h-2.5 w-2.5" />}
            label="Decompose"
            tooltipContent="Query decomposition — breaks complex multi-hop questions into parallel sub-queries"
          />}
          {capabilities?.features.parentChild && <TogglePill
            active={useParentChild}
            onClick={() => setUseParentChild((v) => !v)}
            icon={<Layers className="h-2.5 w-2.5" />}
            label="Parent chunks"
            tooltipContent="Small-to-big retrieval — expands matched child chunks to larger parent context windows"
          />}
          {capabilityError && <span role="status" className="text-xs">Provider details unavailable; advanced modes are disabled.</span>}
          {capabilities && <span className="text-xs text-[var(--color-text-muted)]">{capabilities.provider} · {capabilities.generationModel}</span>}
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
            aria-label="Ask a question about your documents"
            maxLength={2000}
            disabled={isLoading || historyLoading || !!historyError}
            className="min-w-0 flex-1 resize-none rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3.5 py-2.5 text-sm text-[var(--color-text)] placeholder-[var(--color-text-muted)] outline-none transition-colors focus:border-[var(--color-accent)] disabled:opacity-50"
          />
          <button
            onClick={sendMessage}
            aria-label="Send question"
            disabled={isLoading || historyLoading || !!historyError || !query.trim()}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--color-accent)] text-white shadow-sm transition-all hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-1.5 text-[10px] text-[var(--color-text-muted)]">
          {query.length}/2000 · Enter to send · Shift+Enter for a new line
          <br />Sources identify retrieved context; verify important answers against the original documents.
        </p>
      </div>
    </div>
  );
}
