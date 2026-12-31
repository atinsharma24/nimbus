export interface CitationSource {
  documentId: string;
  filename: string;
  chunkIndex: number;
  score: number;
}

export type ChatEvent = { type: 'text'; text: string } | { type: 'citations'; sources: CitationSource[] } | { type: 'error'; message: string };

// SSE v1: each data frame contains one JSON event. Text never becomes framing.
export class ChatStreamParser {
  private buffer = '';
  private terminal = false;
  done = false;

  feed(text: string, end = false): ChatEvent[] {
    this.buffer += text;
    const frames = this.buffer.split(/\r?\n\r?\n/);
    this.buffer = frames.pop() ?? '';
    // A truncated frame is incomplete even if it resembles a valid event.
    if (end && this.buffer.trim()) {
      this.buffer = '';
      if (!this.terminal) return [...this.parse(frames), ...this.fail()];
    }
    return this.parse(frames);
  }

  private fail(): ChatEvent[] {
    this.terminal = true;
    this.done = false;
    return [{ type: 'error', message: 'The response was interrupted. Any partial answer is shown above. Check provider access and retry.' }];
  }

  private parse(frames: string[]): ChatEvent[] {
    const events: ChatEvent[] = [];
    for (const frame of frames) {
      if (this.terminal || !frame.trim() || frame.startsWith(':')) continue;
      try {
        if (!frame.startsWith('data: ')) throw new Error('Invalid frame');
        const value = JSON.parse(frame.slice(6));
        if (value?.type === 'delta' && typeof value.text === 'string') events.push({ type: 'text', text: value.text });
        else if (value?.type === 'citations' && Array.isArray(value.sources)) {
          const sources = value.sources.filter((s: CitationSource) => s && typeof s.documentId === 'string' && typeof s.filename === 'string' && Number.isInteger(s.chunkIndex) && s.chunkIndex >= 0 && typeof s.score === 'number' && Number.isFinite(s.score));
          events.push({ type: 'citations', sources });
        } else if (value?.type === 'done') { this.done = true; this.terminal = true; }
        else { events.push(...this.fail()); }
      } catch { events.push(...this.fail()); }
    }
    return events;
  }
}

export interface ExportMessage {
  role: 'user' | 'assistant';
  content: string;
  citations?: CitationSource[];
  error?: string;
}

export function conversationMarkdown(messages: ExportMessage[]): string {
  return '# Nimbus conversation\n\n' + messages.map((m) => {
    const sources = m.citations?.map((s) => `- ${s.filename.replace(/[\r\n]/g, ' ')} (chunk ${s.chunkIndex + 1})`).join('\n');
    return `## ${m.role === 'user' ? 'You' : 'Nimbus'}\n\n${m.content}${m.error ? `\n\nResponse incomplete: ${m.error}` : ''}${sources ? `\n\nSources supplied for this response:\n${sources}` : ''}`;
  }).join('\n\n') + '\n';
}

export function uploadMime(file: { name: string; type: string; size: number }): string {
  if (!file.size) throw new Error('This file is empty. Choose a document with content.');
  if (file.size > 4 * 1024 * 1024) throw new Error('Maximum file size is 4 MiB.');
  const ext = file.name.split('.').pop()?.toLowerCase();
  const mime = ext === 'pdf' ? 'application/pdf' : ext === 'md' ? 'text/markdown' : ext === 'txt' ? 'text/plain' : '';
  if (!mime) throw new Error('Choose a PDF, Markdown (.md), or TXT file.');
  return mime;
}
