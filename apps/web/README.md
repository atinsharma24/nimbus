# @nimbus/web

> The Next.js 14 App Router application — the user-facing interface and HTTP boundary layer.

---

## What this app contains

```
app/
├── page.tsx                 Main page — sidebar (conversations + docs) + tabbed right panel
├── layout.tsx               Root layout — global metadata, font, dark theme
├── globals.css              CSS custom properties for the dark theme
│
├── api/
│   ├── documents/
│   │   ├── route.ts         POST /api/documents  — file upload + awaited ingestion
│   │   │                    GET  /api/documents  — list all documents with status
│   │   └── [id]/
│   │       ├── route.ts     GET  /api/documents/:id  — document detail + chunk count
│   │       │                DELETE /api/documents/:id — delete document + cascade chunks
│   │       └── reindex/
│   │           └── route.ts POST /api/documents/:id/reindex — delete chunks + re-ingest from stored raw_content
│   ├── chat/
│   │   └── route.ts         POST /api/chat — RAG query + SSE streaming + evaluation
│   ├── conversations/
│   │   ├── route.ts         GET /api/conversations — list all conversations
│   │   └── [id]/route.ts    GET /api/conversations/:id — conversation with messages
│   ├── collections/
│   │   ├── route.ts         GET /api/collections  — list collections
│   │   │                    POST /api/collections — create collection
│   │   └── [id]/
│   │       ├── route.ts     GET /api/collections/:id    — detail + member docs
│   │       │                PATCH /api/collections/:id  — update name/description
│   │       │                DELETE /api/collections/:id — delete (cascade memberships)
│   │       └── documents/
│   │           └── route.ts POST   /api/collections/:id/documents — add doc (idempotent)
│   │                        DELETE /api/collections/:id/documents — remove doc
│   └── analytics/
│       └── route.ts         GET /api/analytics — latency percentiles, quality scores, daily volume
│
└── components/
    ├── upload-zone.tsx        Drag-and-drop file upload state machine
    ├── document-list.tsx      Document status list with auto-polling, delete, and reindex buttons
    ├── conversation-list.tsx  Conversation history sidebar with selection
    ├── collection-picker.tsx  Collection scope selector + inline create
    ├── chat-window.tsx        SSE streaming chat + citation chips + HyDE/Decompose toggles
    └── analytics-panel.tsx    Latency, quality score charts, daily query volume, top documents
```

---

## API Routes

### Documents

#### `POST /api/documents` — upload a document

**Request:** `multipart/form-data` with a `file` field

**Validation:** presence, max 4 MiB, MIME types: `text/plain`, `text/markdown`, `application/pdf`

**Response (201, after indexing completes):**
```json
{ "documentId": "uuid", "filename": "report.pdf", "status": "indexed" }
```

The request stays open until ingestion completes. Failures return redacted guidance (503); oversized files return 413.

#### `GET /api/documents` — list documents

```json
{
  "documents": [
    { "id": "uuid", "filename": "report.pdf", "status": "indexed", "mimeType": "application/pdf", "createdAt": "..." }
  ]
}
```

#### `DELETE /api/documents/:id` — delete document

Deletes the document row (cascade deletes all associated chunks via FK). Returns 204.

#### `POST /api/documents/:id/reindex` — re-index from stored bytes

Re-ingests a document without re-uploading: deletes existing chunks, then runs ingestion from the `raw_content` column. Returns 200 with `status: "indexed"` after completion; pending/processing or concurrent retries return 409.

---

### Chat

#### `POST /api/chat` — RAG query

**Request:**
```json
{
  "query": "string (1–2000 chars, required)",
  "conversationId": "uuid (optional) — continue existing conversation",
  "collectionId": "uuid (optional) — scope retrieval to this collection",
  "useHyde": true,
  "useDecomposition": true
}
```

**Response headers:**
```
Content-Type: text/event-stream
X-Pipeline-Latency-Ms: 743
X-Conversation-Id: uuid   ← set when a new conversation was created
```

**Body (SSE stream):**
```
data: Based on the report, Q3 revenue was $4.2M.\n\n
data: {"_type":"citations","sources":[{"documentId":"...","filename":"report.pdf","chunkIndex":3,"score":0.92}]}\n\n
data: [DONE]\n\n
```

The `{"_type":"citations"}` event is always the last event before `[DONE]`.

---

### Conversations

#### `GET /api/conversations` — list conversations
```json
{ "conversations": [{ "id": "uuid", "title": "...", "createdAt": "...", "updatedAt": "..." }] }
```

#### `GET /api/conversations/:id` — conversation with messages
```json
{
  "conversation": { "id": "uuid", "title": "..." },
  "messages": [
    { "id": "uuid", "role": "user", "content": "...", "createdAt": "..." },
    { "id": "uuid", "role": "assistant", "content": "...", "createdAt": "..." }
  ]
}
```

---

### Collections

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/collections` | List all collections |
| `POST` | `/api/collections` | Create: `{ name, description? }` |
| `GET` | `/api/collections/:id` | Detail with member document IDs |
| `PATCH` | `/api/collections/:id` | Update: `{ name?, description? }` |
| `DELETE` | `/api/collections/:id` | Delete + cascade memberships |
| `POST` | `/api/collections/:id/documents` | Add: `{ documentId }` (idempotent) |
| `DELETE` | `/api/collections/:id/documents` | Remove: `{ documentId }` |

---

### Analytics

#### `GET /api/analytics` — query statistics

```json
{
  "totalQueries": 142,
  "avgLatencyMs": 734,
  "p95LatencyMs": 1203,
  "avgFaithfulness": 0.87,
  "avgRelevance": 0.91,
  "dailyVolume": [{ "date": "2026-06-11", "count": 12 }],
  "topDocuments": [{ "documentId": "uuid", "filename": "report.pdf", "queryCount": 34 }]
}
```

---

## UI Components

### `UploadZone`

State machine: `idle → uploading → success / error`

- Drag-and-drop or click-to-browse
- Client-side MIME type and size validation (UX feedback before network round trip)
- Calls `onUploadComplete()` prop on success

### `DocumentList`

- Fetches `GET /api/documents` on mount and on `refreshTrigger` prop change
- Polls every 3 seconds while any document has `status: 'pending' | 'processing'`
- Stops polling when all documents are in a terminal state
- Shows delete (🗑) and reindex (↺) action buttons per document

### `ConversationList`

- Lists all conversations with creation time
- Click to load and continue a conversation in `ChatWindow`
- New query with no `conversationId` → server creates a new conversation

### `CollectionPicker`

- Dropdown to select an active collection (scopes retrieval)
- "All documents" option clears the collection filter
- Inline create form for new collections

### `ChatWindow`

- Sends `POST /api/chat` on Enter key or Send button
- Reads SSE stream via `response.body.getReader()` + `TextDecoder`
- Appends each token to the assistant message in real-time
- Detects `{"_type":"citations"}` terminal event → renders citation chips below the response
- **HyDE toggle pill** — enables Hypothetical Document Embeddings for the next query
- **Decompose toggle pill** — enables query decomposition fan-out for the next query
- Logs `X-Pipeline-Latency-Ms` and `X-Conversation-Id` headers to the browser console

### `AnalyticsPanel`

- Summary cards: total queries, avg latency, P95 latency, avg faithfulness, avg relevance
- Daily query volume bar chart (last 30 days)
- Top-5 most-queried documents

---

## Dark theme

CSS custom properties defined in `app/globals.css` and used via Tailwind's arbitrary value syntax (`bg-[var(--color-bg)]`):

| Variable | Value | Usage |
|---|---|---|
| `--color-bg` | `#0f1117` | Page background |
| `--color-surface` | `#1a1d27` | Panel / sidebar background |
| `--color-surface-2` | `#23263a` | Input backgrounds |
| `--color-border` | `#2d3148` | All borders |
| `--color-text` | `#e2e5f0` | Primary text |
| `--color-text-muted` | `#8891b4` | Secondary / hint text |
| `--color-accent` | `#06b6d4` | Cyan — buttons, active states |
| `--color-accent-dim` | `#06b6d41a` | Cyan at 10% opacity — badges |
| `--color-success` | `#10b981` | Green — "indexed" status |
| `--color-error` | `#ef4444` | Red — "failed" status + error messages |

---

## Next.js configuration

`next.config.mjs` sets `serverExternalPackages` for modules that must not be bundled by webpack:

```javascript
serverExternalPackages: ['postgres', 'pdf-parse', '@xenova/transformers']
```

All API routes export `export const dynamic = 'force-dynamic'` to prevent Next.js from attempting static generation at build time.

Upload/reindex completion and the route-tree description above follow [`upload:114–122`](app/api/documents/route.ts#L114-L122) and [`reindex:90–97`](app/api/documents/[id]/reindex/route.ts#L90-L97).

### Interrupted chat stream

HTTP 200 alone does not mean the answer completed. The server can terminate with
`event: error` and JSON `data` containing `code: "STREAM_INTERRUPTED"`, without
`[DONE]`. The client preserves partial answer text, shows local interruption
and retry guidance, and does not render the error payload as answer text.
EOF without `[DONE]` is also incomplete. Normal completion still permits
citations after `[DONE]`. Sources: [`chat route:175–183`](app/api/chat/route.ts#L175-L183), [`parser:1–52`](app/components/chat-stream.ts#L1-L52), [`client:379–410`](app/components/chat-window.tsx#L379-L410).

### Frontend helper tests

Run `pnpm --filter @nimbus/web test`, or `pnpm test` for both offline suites.
`scripts/test-frontend.mjs` uses the installed TypeScript compiler to compile the
two dependency-free helpers in a disposable directory before running `node:test`.
This avoids requiring native TypeScript imports unavailable in CI's Node 20.
The root typecheck checks types separately. No new dependencies are needed.
