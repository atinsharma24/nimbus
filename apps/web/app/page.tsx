'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { LayoutDashboard, MessageSquare, BarChart2, FolderOpen, X, Menu } from 'lucide-react';
import { TooltipProvider } from './components/ui/tooltip';
import { UploadZone } from './components/upload-zone';
import { DocumentList } from './components/document-list';
import { ChatWindow } from './components/chat-window';
import { ConversationList } from './components/conversation-list';
import { CollectionPicker } from './components/collection-picker';
import { AnalyticsPanel } from './components/analytics-panel';
import { ThemeToggle } from './components/theme-toggle';
import { CommandPalette } from './components/command-palette';

type RightPanelTab = 'chat' | 'analytics';

export default function Home() {
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<RightPanelTab>('chat');
  const [refreshConversations, setRefreshConversations] = useState(0);
  const [refreshDocuments, setRefreshDocuments] = useState(0);
  const [chatReset, setChatReset] = useState(0);
  const [commandOpen, setCommandOpen] = useState(false);
  const uploadTriggerRef = useRef<HTMLInputElement>(null);
  const [mobileSidebar, setMobileSidebar] = useState(false);

  // ⌘K / Ctrl+K global keyboard shortcut
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setCommandOpen((v) => !v);
      }
    };
    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, []);

  const handleConversationCreated = useCallback((id: string) => {
    setActiveConversationId(id);
    setRefreshConversations((n) => n + 1);
  }, []);

  const handleSelectConversation = useCallback((id: string) => {
    setActiveConversationId(id);
    setRightTab('chat');
    setMobileSidebar(false);
  }, []);

  const handleNewChat = useCallback(() => {
    setChatReset((n) => n + 1);
    setActiveConversationId(null);
    setRightTab('chat');
    setMobileSidebar(false);
  }, []);

  const handleUploadTrigger = useCallback(() => {
    setMobileSidebar(true);
    uploadTriggerRef.current?.click();
  }, []);

  return (
    <TooltipProvider>
      <div className="workspace-shell flex w-full flex-col md:flex-row overflow-hidden bg-[var(--color-bg)]">
        {/* ⌘K Command Palette */}
        <CommandPalette
          open={commandOpen}
          onOpenChange={setCommandOpen}
          onNewChat={handleNewChat}
          onSwitchTab={(tab) => { setRightTab(tab); setMobileSidebar(false); setCommandOpen(false); }}
          onUpload={handleUploadTrigger}
        />

        <div className="flex shrink-0 items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 md:hidden">
          <span className="text-sm font-bold">Nimbus</span>
          <button aria-controls="workspace-sidebar" aria-expanded={mobileSidebar} onClick={() => setMobileSidebar((v) => !v)} className="flex items-center gap-2 rounded-lg border border-[var(--color-border)] px-3 py-2 text-xs">
            {mobileSidebar ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            {mobileSidebar ? 'Back to workspace' : 'Documents & history'}
          </button>
        </div>
        {/* ── Left sidebar ── */}
        <aside id="workspace-sidebar" aria-label="Documents and conversations" className={`${mobileSidebar ? 'flex' : 'hidden'} min-h-0 w-full flex-1 md:flex md:w-[288px] md:flex-none shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-surface)]`}>
          {/* Branding */}
          <div className="flex items-center justify-between border-b border-[var(--color-border)] px-4 py-3 shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--color-accent)] text-white">
                <LayoutDashboard className="h-4 w-4" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-bold tracking-tight text-[var(--color-text)]">Nimbus</span>
                  <span className="rounded-full bg-[var(--color-accent-dim)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--color-accent)] uppercase tracking-wider">
                    RAG
                  </span>
                </div>
                <p className="text-[10px] text-[var(--color-text-muted)] leading-none mt-0.5">AI Document Workspace</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <ThemeToggle />
            </div>
          </div>

          {/* ⌘K hint */}
          <button
            onClick={() => setCommandOpen(true)}
            className="mx-3 mt-3 shrink-0 flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-xs text-[var(--color-text-muted)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-text)]"
          >
            <span className="flex-1 text-left">Search commands…</span>
            <kbd className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[9px] font-mono">⌘K</kbd>
          </button>

          {/* Scrollable content */}
          <div className="flex flex-col flex-1 overflow-y-auto mt-3">
            {/* Conversations */}
            <div className="border-b border-[var(--color-border)] px-3 pb-4 shrink-0">
              <SectionHeader icon={<MessageSquare className="h-3 w-3" />} title="Conversations" />
              <ConversationList
                activeId={activeConversationId}
                onSelect={handleSelectConversation}
                onNewChat={handleNewChat}
                refreshTrigger={refreshConversations}
              />
            </div>

            {/* Collections */}
            <div className="border-b border-[var(--color-border)] px-3 py-4 shrink-0">
              <SectionHeader icon={<FolderOpen className="h-3 w-3" />} title="Collections" />
              <p className="mb-2 text-[10px] text-[var(--color-text-muted)]">
                Scope retrieval to a document collection
              </p>
              <CollectionPicker activeId={activeCollectionId} onSelect={setActiveCollectionId} />
            </div>

            {/* Upload */}
            <div className="border-b border-[var(--color-border)] px-3 py-4 shrink-0">
              <SectionHeader title="Upload" />
              {/* Hidden trigger ref for command palette */}
              <UploadZone inputRef={uploadTriggerRef} onUploadComplete={() => setRefreshDocuments((n) => n + 1)} />
            </div>

            {/* Documents */}
            <div className="flex-1 px-3 py-4 min-h-0">
              <SectionHeader title="Documents" />
              <DocumentList refreshTrigger={refreshDocuments} />
            </div>
          </div>
        </aside>

        {/* ── Right panel ── */}
        <main className={`${mobileSidebar ? 'hidden' : 'flex'} min-h-0 min-w-0 flex-1 md:flex flex-col overflow-hidden bg-[var(--color-bg)]`}>
          {/* Tab bar */}
          <div className="flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-surface)] px-2 sm:px-4 gap-2 flex-wrap shrink-0">
            <div className="flex">
              <TabButton
                active={rightTab === 'chat'}
                icon={<MessageSquare className="h-3.5 w-3.5" />}
                label="Chat"
                onClick={() => setRightTab('chat')}
              />
              <TabButton
                active={rightTab === 'analytics'}
                icon={<BarChart2 className="h-3.5 w-3.5" />}
                label="Analytics"
                onClick={() => setRightTab('analytics')}
              />
            </div>

            {activeCollectionId && rightTab === 'chat' && (
              <div className="flex items-center gap-1.5 rounded-full border border-[var(--color-accent-dim)] bg-[var(--color-accent-dim)] px-2.5 py-1 text-xs text-[var(--color-accent)]">
                <FolderOpen className="h-3 w-3" />
                <span>Scoped to collection</span>
                <button
                  onClick={() => setActiveCollectionId(null)}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-[var(--color-accent)] hover:text-white transition-colors"
                  aria-label="Clear collection scope"
                  title="Clear collection scope"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-1 flex-col overflow-hidden">
            {rightTab === 'chat' ? (
              <ChatWindow
                resetTrigger={chatReset}
                conversationId={activeConversationId}
                onConversationCreated={handleConversationCreated}
                collectionId={activeCollectionId}
              />
            ) : (
              <AnalyticsPanel />
            )}
          </div>
        </main>
      </div>
    </TooltipProvider>
  );
}

function SectionHeader({ title, icon }: { title: string; icon?: React.ReactNode }) {
  return (
    <h2 className="mb-2.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest text-[var(--color-text-muted)]">
      {icon}
      {title}
    </h2>
  );
}

function TabButton({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`flex items-center gap-1.5 px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
        active
          ? 'border-[var(--color-accent)] text-[var(--color-accent)]'
          : 'border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text)]'
      }`}
    >
      {icon}
      {label}
    </button>
  );
}
