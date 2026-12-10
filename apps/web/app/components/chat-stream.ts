export interface CitationSource {
  documentId: string;
  filename: string;
  chunkIndex: number;
  score: number;
}

export type ChatEvent = { type: 'text'; text: string } | { type: 'citations'; sources: CitationSource[] } | { type: 'error'; message: string };

// The existing API sends raw token text in data frames, then [DONE], then citations.
// Keep reading after [DONE]; a token may itself contain newlines or JSON-like text.
export class ChatStreamParser {
  private buffer = '';
  private interrupted = false;
  done = false;

  feed(text: string, end = false): ChatEvent[] {
    this.buffer += text;
    // Wait for the next frame marker to distinguish framing newlines from raw
    // newlines inside a token. This introduces at most one token of buffering.
    const frames = this.buffer.split(/\r?\n\r?\n(?=(?:event: error\r?\n)?data: )/);
    this.buffer = frames.pop() ?? '';
    if (end && this.buffer) {
      frames.push(this.buffer.replace(/\r?\n\r?\n$/, ''));
      this.buffer = '';
    }
    const events: ChatEvent[] = [];
    for (const frame of frames) {
      if (this.interrupted) continue;
      if (/^event: error\r?\ndata: /.test(frame)) {
        this.interrupted = true;
        this.done = false;
        // Display local guidance rather than arbitrary server/provider payloads.
        events.push({ type: 'error', message: 'The response was interrupted. Any partial answer is shown above. Check provider access and retry.' });
        continue;
      }
      if (!frame.startsWith('data: ')) continue;
      const data = frame.slice(6);
      if (data === '[DONE]') { this.done = true; continue; }
      try {
        const parsed = JSON.parse(data);
        if (parsed?._type === 'citations') {
          if (Array.isArray(parsed.sources)) {
            const sources = parsed.sources.filter((s: CitationSource) =>
              s && typeof s.documentId === 'string' && typeof s.filename === 'string' &&
              Number.isInteger(s.chunkIndex) && s.chunkIndex >= 0 && typeof s.score === 'number' && Number.isFinite(s.score));
            events.push({ type: 'citations', sources });
          }
          continue;
        }
      } catch { /* Plain text tokens are expected. */ }
      events.push({ type: 'text', text: data });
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
