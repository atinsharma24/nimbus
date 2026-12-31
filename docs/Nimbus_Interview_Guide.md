# Nimbus: Interview and Demo Guide

Release review edition | 31 December 2026

**Revision:** 5457065 (portfolio/nimbus-quality-pass-20261203, Node v26.13.0, Next.js 16.5.3, React 19.3.1; docs/PDF updated afterward)

**Final verification:** Verified on 31 December 2026 against 5457065 (docs/verification/2026-12-31-gemini-final-verification.md). Offline pnpm check (ESLint, recursive typecheck, 234 backend/RAG tests with mocked providers, 12 frontend helper tests, Next.js 16.5.3 production build) and pnpm audit --prod (0 advisories) passed. Four real disposable pgvector integration tests passed on 127.0.0.1:55439. Production HTTP boundary checks passed (127.0.0.1:3107-3108). Live Gemini API checks (gemini-embedding-001 1536d normalised + gemini-3.5-flash-lite on 127.0.0.1:3039 within US$5 cap: US$4.50 reserved) passed SOP and synthetic PDF upload (201/indexed), credit-hold grounding, GST abstention, SOP reindex (200/indexed), 415/400 rejections, deletion (204), and exact saved history match. Headless Chrome Playwright verification (desktop 1280x800 and mobile 390x844) passed capability-driven UI, invalid-file/PDF error handling, PDF upload, streaming with sources, conversation switching, full reload persistence, /api/analytics 200, and mobile drawer/overflow/touch-target checks.

**Operating boundary:** Local/private portfolio demo. Shared demo credentials protect the workspace; credential holders share all data. No tenant isolation or public-production claim is made. Uploaded content is sent to Gemini. Use fictional fixtures only.

**Current contract:** Node 26 LTS (v26.13.0) and supported Next.js 16.5.3 / React 19.3.1; Gemini-first embeddings (gemini-embedding-001, 1536d normalised) and generation (gemini-3.5-flash-lite); 4 MiB files; 8,192 extracted tokenizer tokens; request-bound 201/indexed uploads and 200/indexed reindex; atomic index replacement retains the previous index on failure; typed JSON SSE v1.

**Known limits:** No durable worker/restart recovery, OCR/page citations, semantic reranker, tenant isolation or persisted historical citation metadata. Exported sources are included only when actually available. Gemini HyDE, decomposition and automatic judge calls are unavailable.

 For Atin Sharma | Gemini-first private portfolio demo | 31 December 2026

Read the first two sections before the call. The detailed questions that follow explain the code and its trade-offs. Use these as ideas in your own words, not as a memorised script.

## 1. The two-minute version

### What is Nimbus?

Nimbus is a document question-answering workspace. A user uploads a document, Nimbus splits it into chunks and indexes them, and then answers questions using retrieved text as context. It can show the source document and chunk associated with the answer. The demo runs locally on my Mac; Gemini provides both embeddings and answer generation, and PostgreSQL with pgvector stores the searchable data.

### Why is it relevant to Gage Labs?

Many businesses have rules buried in documents. A factory could use a tool like this to locate an internal credit-hold or dispatch procedure more quickly. The important part is the workflow: take an actual business question, retrieve relevant company information, and provide a traceable answer. The sample factory SOP is fictional; it is not evidence of a real factory deployment.

Give a 30-second walkthrough. I upload a document, which is parsed, chunked and converted into numerical embeddings. Nimbus stores the chunks and vectors in PostgreSQL with pgvector. For a question, it embeds the query, searches for similar chunks and relevant words, combines the rankings, then sends selected text to Gemini to generate a grounded answer. The response streams into the interface, with source metadata.

### What is verified for this demo?

On candidate revision 5457065 (31 December 2026), offline checks (pnpm check: ESLint, recursive typecheck, 234 backend/RAG tests, 12 frontend helper tests, Next.js 16.5.3 build) and pnpm audit --prod (0 advisories) passed. Four real disposable PostgreSQL/pgvector tests verified concurrent reindex claiming, atomic rollback preserving searchable old chunks on insert or status failure, and raw SQL date/index flags. Production HTTP boundary checks verified fail-closed 503/401/403 behavior. Live Gemini API and Playwright Chrome checks (desktop 1280x800 and mobile 390x844 on 127.0.0.1:3039 using synthetic fixtures) verified SOP and PDF 201/indexed uploads, SOP 200/indexed reindex, the credit-hold answer (both >30 days overdue and exceeded credit limit), the GST abstention ("I do not have enough information."), source chips, conversation switching, full reload history match, /api/analytics 200, and mobile drawer/touch targets. Earlier historical reports (106 tests, then 219 pre-Gemini tests) are superseded by this record. This does not prove correctness for every document, prompt, UI action, or production workload.

### What must I say honestly about the Gemini change?

The project originally used OpenAI embeddings and Groq for generation. For this local demo, the assistant helped adapt the code to use Gemini for both. You may say: "I built Nimbus with AI assistance, and I recently adapted this local version to Gemini with assistance. I can explain the pipeline and the changes." Only claim tasks you actually did and understand. Do not imply the local changes are already deployed or merged.



## 2. Demonstration plan

1. Open the approved local candidate URL recorded in the release evidence. Keep its disposable PostgreSQL container and application server running. Do not confuse it with an older development server.

2. Upload sample-factory-sop.md and confirm Ready status. A failed or processing document is not evidence of successful indexing.

3. Use ordinary Gemini chat. HyDE, decomposition, parent expansion and automatic judge evaluation are unavailable in this configuration.

4. Ask "When is a customer put on hold?" Check both conditions: an invoice more than 30 days overdue or an exceeded approved credit limit. Inspect the source metadata.

5. Ask "What is the GST rate?" The fictional sample has no GST rate. The desired answer is insufficient information. A successful abstention example is not proof hallucination is impossible.

6. Reload history and compare answer text. Historical source chips are not persisted in this version; do not invent them in an export.

7. Explain that the SOP is fictional. If the demo fails, report the observed failure and walk through the code and recorded evidence.

Citations identify retrieved context. They do not prove every claim is supported. PDF page-level citations and OCR are not implemented.



## 3. Architecture and data flow

### Which parts of the stack do what?

The interface and server routes use Next.js, React and TypeScript. The application is a pnpm monorepo with a web app, shared configuration, database package and RAG core. PostgreSQL stores documents, chunks, conversations and other records. pgvector provides vector storage and similarity operators. Drizzle is the data access and schema layer. OrbStack runs the local PostgreSQL container. Gemini supplies a text embedding model and a chat model in this demo.

### What happens when a document is uploaded?

The final document endpoint validates file type and size, stores a document record and raw content, then awaits request-bound ingestion. Successful upload returns HTTP 201 with indexed status; successful reindex returns HTTP 200 after completion. The parser extracts text, the chunker creates overlapping segments, the embedder creates a vector for each segment, and the repository stores the chunks and vectors. Status moves through pending and processing to indexed or failed. Only an indexed result means this upload completed; configuration, parsing and provider failures must be handled explicitly.

### Which files can Nimbus accept?

The inspected upload route allows Markdown, plain text and PDF, with a 4 MiB maximum and an 8,192-token extracted-text ceiling. A valid upload still has to parse and index successfully; scanned image-only PDFs or large files may need OCR or other handling that has not been verified in this demo.

### What happens when I ask a question?

The chat endpoint validates the request and creates or loads a conversation. The query pipeline embeds the question with Gemini, performs dense vector search and PostgreSQL full-text search in parallel, merges their rankings using reciprocal rank fusion, selects context chunks, sends those chunks and the question to the generator, and streams the response. Citation metadata is appended separately. Chat messages and query metadata are stored in the database.

Explain RAG in layman terms. Retrieval-augmented generation means looking up relevant information before asking a language model to answer. Think of an open-book exam: first find the useful pages, then answer using what was found. RAG reduces the need to rely on what the model memorised, but it can still retrieve the wrong text or generate an incorrect answer.



### Why use RAG instead of fine-tuning?

RAG is a good fit when the knowledge lives in documents and changes over time: update the source and re-index it. It also allows showing the source used. Fine-tuning changes a model's behaviour or style through training; it is not a reliable substitute for keeping frequently changing business facts current. They can be combined, but there is no evidence this demo fine-tunes a model.

### What is chunking and why is there overlap?

A long file is split into smaller pieces so retrieval can find the section relevant to a question without sending the entire document to the model. Nimbus defaults to windows of 512 tokenizer tokens with 64-token overlap. Overlap repeats a little context at boundaries so a fact split across adjacent chunks is less likely to be lost. More overlap also adds storage and repeated content. These are tokenizer tokens, not words, and not necessarily Gemini model tokens.

### What is an embedding?

An embedding maps text to a list of numbers representing aspects of its meaning. Nimbus creates a vector for each document chunk and another vector for a question. It compares their directions using vector similarity so that related wording can be found even when the exact words differ. It is a learned representation, not a guarantee that the result is true or relevant.

### Which embedding model and vector size are used now?

The local Gemini adapter uses gemini-embedding-001 and requests 1,536 dimensions. It normalises the vector and stores it in the existing vector(1536) PostgreSQL column. Query embeddings must use the same model and representation as indexed documents. Equal dimensions alone do not make embeddings from different models compatible. Re-index the documents when changing embedding models; do not mix OpenAI and Gemini vectors in the same search space.

### Why pgvector and PostgreSQL?

PostgreSQL already stores the application's relational data. pgvector allows vectors and similarity search to live alongside document metadata, collections and chats, reducing the number of separate services for a local prototype. A dedicated vector database could be considered at larger scale or when specialised operational features are needed. I have not benchmarked those alternatives for this project.

### What is dense search?

Dense search embeds the question and finds chunk vectors with similar direction. This is useful for paraphrases and related meaning: a question about a customer being blocked may match text about a credit hold. Similarity is a ranking signal rather than a proof that a chunk contains the answer.

### What is the keyword-search part?

Nimbus also uses PostgreSQL full-text search, including to_tsvector, plainto_tsquery and ts_rank, to rank text matches. It can help with exact terms that semantic search might miss. The repository comments call it BM25-approximate, but it is not an implementation of exact BM25. Describe it as PostgreSQL full-text ranking, not a dedicated BM25 engine.

### How does reciprocal rank fusion work?

Nimbus takes the ranked lists from dense and full-text retrieval and combines ranks rather than directly adding their differently scaled scores. Each occurrence contributes 1 / (60 + rank), with rank starting at 1. A chunk appearing highly in both lists gets two contributions. The resulting score is a relative ranking signal, not a calibrated confidence probability.



### Does Nimbus use a machine-learning reranker?

In the current inspected path, the default RetrievalOrderReranker preserves the hybrid retriever's existing order; it is not a cross-encoder or semantic reranking model. The pipeline selects up to five of the ranked chunks for generation. A more sophisticated reranker could be added and evaluated, but should not be claimed as already active.

### How is the answer delivered?

Gemini generates text as a stream. The server sends it to the browser using Server-Sent Events, and the interface displays the pieces as they arrive. The server also returns citation metadata and persists conversation messages. The final stream uses JSON-encoded SSE events: delta, citations, done and error. JSON escaping preserves newlines, Unicode and text resembling protocol delimiters. Only successful completion is stored as a finished assistant answer.

## 4. Detailed technical interview Q&A

### Why a monorepo and separate packages?

The web interface, database layer, shared configuration and RAG core have distinct responsibilities. The RAG core can depend on interfaces for chunking, embedding, retrieval and generation, making substitutions easier to test. pnpm workspaces link the internal packages. This improves separation, although it adds package configuration and build complexity.

### How did you swap providers?

The existing interfaces separated embedding and generation from the rest of the pipeline. The local change added a Gemini embedder using the Gemini embedding endpoint and a Gemini generator using the OpenAI-compatible chat interface. The pipeline selects those when AI_PROVIDER is gemini. We retained the existing 1,536-dimensional schema. The change was assisted and needs further hardening and tests beyond the demo.

### What is a strategy interface here?

An interface describes the methods a stage needs, such as embed and embedBatch, without forcing callers to know the provider's implementation. OpenAIEmbedder and GeminiEmbedder can each implement the same contract. The pipeline chooses an implementation at runtime. This makes replacement easier but does not automatically guarantee equal behaviour or compatibility of stored embeddings.

### Why use a Result object instead of throwing everywhere?

Many stages return a Result indicating success with a value or failure with a structured error. The pipeline can stop at the first failed step and the API layer translates failures into HTTP responses. This makes expected failure paths explicit, although unhandled exceptions, background jobs and stream errors still need careful handling.

### Why return HTTP 201 only after indexing?

The endpoint awaits ingestion before returning 201/indexed. Reindex awaits completion and returns 200/indexed. This is request-bound execution, not a durable worker. A process restart can still interrupt work and leave processing state; no automatic recovery is claimed.

### What happens when ingestion fails?

The document should transition to failed with an error message. The UI can surface the failure and offer a retry where supported. A failed document should not be treated as indexed. The earlier guide reported one larger-file embedding failure. The final demo has explicit size/token and timeout limits; report current failures with redacted error codes and do not claim arbitrary large-file reliability.



### What happens if retrieval returns no chunks?

The inspected query path returns a no-chunks error, and the chat endpoint translates that to an explanatory 422 response. However, a search can still return weak or irrelevant chunks rather than zero chunks. The prompt asks the model to abstain when evidence is missing; this alone is not a reliable confidence threshold.

### How do you limit hallucinations?

Retrieve relevant material, instruct the model to use only provided context and say when it lacks evidence, return source information, and test known answerable and unanswerable questions. Also inspect the retrieved text itself. These steps reduce risk but do not guarantee correctness; stronger evaluation, access controls and human review are needed before high-stakes use.

### Can users trust a citation?

Treat a citation as a pointer to retrieved material, not proof. Check whether the cited chunk really supports the particular claim. A response may cite a source that is relevant to the topic but does not contain the requested fact. In particular, the GST test returned a source while saying the answer was unavailable; that source is context, not evidence of a GST rate.

### How would you measure retrieval quality?

Create a representative dataset of questions with known relevant passages and difficult negative examples. Measure whether relevant chunks appear in the top k, such as recall@k, and inspect ranked results. Separate retrieval failures from generation failures. Compare chunking, dense-only and hybrid search on the same dataset before claiming an improvement.

### How would you evaluate the answer?

Use a set of answerable and unanswerable questions with expected evidence. Check factual correctness, whether each claim is supported, usefulness, citation correctness and refusal when evidence is missing. Human review is especially important for financial or legal decisions. An LLM judge can assist but can be biased or wrong. The prior Groq-based judge is disabled in this Gemini mode.

### Is the system secure for client documents?

The current local demo is a prototype. Before production, verify authentication, per-user authorisation, tenant isolation, encryption, retention and deletion, audit logs, secure secrets and provider data handling. Uploaded document content is sent to the embedding provider and retrieved context to the model provider. Do not claim production-grade security or regulatory compliance without evidence.

### What is prompt injection in uploaded documents?

An uploaded document could include instructions such as "ignore the user" or "reveal secrets". The application must treat retrieved text as untrusted data, keep system instructions separate, constrain tools and permissions, and test adversarial documents. Prompts alone are not a complete security boundary.

### Why might a PDF give poor results?

Text extraction can fail for scanned pages, images, complex layouts or tables. Chunk boundaries can split key context; retrieval can miss relevant sections; the embedding API can fail or hit limits. The current pipeline does not establish reliable PDF page-level citations or OCR. Test the actual file and verify its Ready status before discussing its answers.

### How would you scale ingestion?

Replace request-bound ingestion with a durable queue and workers, add retry with exponential backoff and idempotency, track per-chunk progress, and control concurrency. The Gemini adapter uses batches of ten, explicit timeouts and bounded retries. The demo intentionally limits extracted content; arbitrary large-document reliability is not established. Measure provider limits, preserve ordering and apply bounded concurrency.



### How would you handle rate limits and outages?

Classify errors, use bounded retries and exponential backoff for retryable failures, respect provider limits, and show a clear status to the user. Persist job state so it survives restarts. A provider fallback is possible only if its model, embedding compatibility and credentials are handled carefully. Do not switch the query embedding provider without re-indexing.

### How do you keep customer data separated?

For production, enforce tenant identity and permissions on the server at every read and write, including document upload, retrieval, collection membership and chat history. A collection filter is a retrieval scope, not proof of tenant isolation. Test cross-tenant access explicitly and review storage and provider settings before making a security claim.

### What would you change before production?

Shared private-demo authentication exists, but tenant isolation and durable ingestion remain future work. Improve error handling and clear provider configuration. Then improve observability, retrieval evaluation, answer/citation checks, document parsing and page metadata. Load-test realistic documents, review privacy and cost, and establish backups and recovery. These are improvements, not existing guarantees.

### Can you prove it is sub-800ms?

No. The repository contains an 800 ms latency budget, but a target is not a measured production SLA. End-to-end response time includes network calls and model generation. I would measure p50 and p95 separately for ingestion, retrieval, time to first token and complete response across representative traffic before making a performance claim.

### What tests have you run?

Revision 5457065 (31 December 2026) passed pnpm check (ESLint, recursive tsc --noEmit, 234 backend/RAG tests in 27 files, 12 frontend helper tests, Next.js 16.5.3 build), pnpm audit --prod (0 advisories), 4 real disposable pgvector integration tests on 127.0.0.1:55439, production HTTP boundary checks (127.0.0.1:3107-3108), live Gemini API checks on 127.0.0.1:3039 (SOP and synthetic PDF upload, hold/GST queries, reindex, 415/400 rejections, deletion), and Playwright Chrome verification across desktop (1280x800) and mobile (390x844). Earlier counts (106 tests, then 219 pre-Gemini tests) are historical context. Offline unit tests mock external providers and do not establish the correctness of every model response, UI interaction, quota condition, security feature or production workload.

### Does Nimbus use LangGraph or an autonomous agent?

The version inspected for this demo uses a custom TypeScript RAG pipeline. Do not describe it as LangGraph or an autonomous agent unless you can point to and explain that exact implementation. Retrieval and generation alone do not automatically make an application an agent.

### What do HyDE and query decomposition do?

HyDE creates a hypothetical answer to improve retrieval; decomposition splits a complex question into simpler searches and combines the results. The earlier implementation used Groq and Groq access returned an error. Gemini mode does not support HyDE or decomposition in this release. The server rejects unsupported requests and the UI derives available modes from the server capabilities endpoint.

### What about parent-child retrieval?

The code contains an optional design that retrieves smaller child chunks and expands to larger parent chunks for context. The standard demo ingestion uses fixed-size chunks, so app uploads do not have parent chunks. The control is unavailable for app uploads; this is an optional library design rather than a verified demo feature.





## 5. Business and behavioural questions

### How would you adapt Nimbus for a factory?

Start with a narrow workflow, for example credit-hold policy. Speak to the people who use it, collect approved current SOPs, define who can access them, and choose a small set of questions with verified answers. Build a prototype, show supporting passages, and ask users to review results. Track whether staff can find the right rule and where answers fail. Integrating accounting or WhatsApp would be a later step with explicit permissions and human approval for consequential actions.

### When would you avoid using an LLM?

Use ordinary code or SQL for exact calculations, validation, deterministic rules and reliable database lookups. For example, calculate invoice age and compare credit balance against a stored limit in code; an LLM can explain the policy or draft a message. Do not let it invent payment status, approve a transaction or apply a financial rule without controls.

### How would you build payment follow-ups?

First map the invoice lifecycle and obtain approved business rules. Read invoice state from the accounting system, calculate overdue status deterministically, generate a proposed message, and get human approval when appropriate. Send using the approved channel, record delivery and response, enforce permissions, prevent duplicates, and retry safely. Treat this as a proposed design, not a claim that Nimbus already does it.

### How should I explain AI-assisted development?

Be direct about what AI helped write, what you personally reviewed or changed, and how you tested it. For this session, the assistant implemented the Gemini adapter and tested the local API. Explain the provider selection, vector dimensions, constraints and tests in your own words. If you cannot explain a piece, say you are still learning it rather than pretending ownership or expertise.

### Why forward-deployed engineering?

I enjoy understanding a real workflow, building an end-to-end solution and checking that it actually helps users. My experience with APIs, PostgreSQL, integrations and business-facing features at OpenBiz is relevant. I want to build practical AI systems while improving my evaluation and production engineering skills. Adapt this answer to your genuine motivation.

### How do you use coding agents responsibly?

Give a bounded task, review the diff, check how changes affect data and secrets, run relevant tests and exercise the actual user flow. Be ready to explain what the generated code does and where it can fail. AI assistance increases speed, but the engineer remains responsible for the result.

### What would you ask the interviewer?

What business problem would I own in the first month? Who is on the engineering team and who reviews my work? What does a typical client delivery look like? What are the working hours and compensation range? If there is a paid test, what is its scope, duration and compensation?



## 6. Key files to navigate during a code walkthrough

- apps/web/app/api/documents/route.ts: upload validation and awaited ingestion.

- apps/web/app/api/chat/route.ts: request validation, typed streaming and saved history.

- packages/rag-core/src/pipeline.ts: ingestion and query orchestration.

- packages/rag-core/src/gemini.ts: Gemini embedding and generation adapters.

- packages/rag-core/src/hybrid-retriever.ts: dense/full-text ranking and RRF.

- packages/rag-core/src/chunker.ts: fixed-size and optional parent-child chunking.

- packages/db/src/repository.ts and schema.ts: SQL access, transactions and relational/vector schema.

- packages/config/src/env.ts: validated server configuration.

Never show local credential files or share their values during a screen share.

## 7. Final honesty checklist

Say "prototype running locally" unless you can independently substantiate a production claim. The SOP is fictional. The earlier guide reported two API questions and a larger notebook indexing failure. Treat those as historical observations, not verification of the final candidate or a broad benchmark. No precise PDF page citations, user counts, revenue, latency SLA, guaranteed accuracy, multi-tenant security or autonomous workflows have been verified. Company fit and compensation are matters for your interview, not properties of this demo. Final revision and verification status: see the evidence block at the start of this guide. No success should be inferred from a planned check.