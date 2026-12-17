# Architecture

## Boundaries

The React application is a static client. `src/core` owns validated data, IndexedDB, imports/exports, scheduling, and text extraction. `src/modules` contains independently selectable user tools. `src/ai` owns explicit provider requests and the isolated embedding worker. `companion` is an independent browser surface with no AI credentials. `src-tauri` supplies native HTTP and user-selected file saving. `local-speech` is an optional loopback adapter, never an application backend.

The same application builds into web, extension, and desktop packages. Each origin has its own database. This deliberately avoids a required login, cloud sync service, database server, or undocumented university API dependency. Portable, versioned backups are the interchange boundary.

## Extending the toolkit

Add a typed module descriptor to `src/modules/registry.ts`, a component under `src/modules`, and a route in `src/ui/context.tsx` and `src/ui/App.tsx`. Declare module dependencies. Keep data operations in core services and validate external inputs with Zod. Disabling a module must not delete data. Add a Dexie schema version when introducing stores; the exported interchange format has an independent version.

The registry is a source-level extension point, not a remote-code plugin loader. Arbitrary downloaded JavaScript would receive access to all local notes and credentials in memory. New capabilities should be reviewed, bundled, and tested before release. Future richer integrations should use explicit, narrow capability interfaces instead of executing user-supplied scripts in the workspace.

## Search pipeline

Text is chunked with overlap, fingerprinted, and indexed only when changed. Every vector records its model signature and source fingerprint. Search ignores outdated or deleted sources. Rebuilding replaces a note's index atomically. Audio is decoded locally into 16 kHz mono windows of up to 30 seconds with overlap. A separate worker loads pinned q4 EmbeddingGemma 2 weights on demand. Search uses normalized truncated 256-dimensional vectors and cosine similarity. Scores are ranking measures, not confidence probabilities.

The first implementation stores vectors in IndexedDB and ranks them in memory. This is intentionally appropriate for a personal collection; very large archives need benchmarks and a bounded retrieval index before scaling. No server vector database is required.

## AI and trust

Provider configuration is local; keys exist only in module memory or the current speech form. Source text is untrusted data enclosed in source markers, never privileged instructions. Prompts ask for evidence-based explanations and honest uncertainty. The model receives no browser-control tools or university credentials. Prompt injection cannot be perfectly prevented through wording; the lack of tool access and explicit source selection are the stronger boundary.

Chat and speech have separate credentials. HTTPS is required except for loopback services. Browser CORS remains enforced. Native HTTP is scoped to HTTPS and loopback URLs because the user must be able to choose a provider; no automatic network tasks invoke it. The application renders responses as plain text, not executable HTML. Changing providers clears the session chat key.

## University integration

Content scripts run on three exact hosts. The small shadow-root panel acts only when clicked. Captures include selected text, a sanitized page URL, optional native media time, and optional user-entered deadline. Query strings and URL fragments are excluded. The extension background validates message type, internal sender, source origin, and capture schema before writing local data. The userscript uses portable download files; there is no public window-message bridge to the workspace.

There is no fetch/XHR/beacon interception, watch-progress manipulation, enrolment mutation, protected-media download, or stealth-client logic. The opt-in Study runner uses a captured chapter list and a same-origin DOM adapter. It plays media, validates short AI answers, fills native inputs, waits five seconds, and submits once. It never parses hidden answer keys or private page application state. Unknown states, failed results, exams, hidden Study tabs, and changed questions pause the run. Reports are recorded and left unsubmitted; official locks are respected. Native video metadata is available only when the page exposes a standard video element; cross-origin player frames may not provide it.

Within a chapter, completed materials advance through the official visible side list when `elementFromPoint` reaches the exact unlocked button. `aria-hidden` alone can describe focus management, but hidden/CSS-hidden, disabled, inert, and covered controls are never activated. No page attributes or handlers are modified to gain access. `opening-next` records a pending transition after counting the confirmed completion once. The next route and rendered material document must both change before processing continues. An interrupted transition needs reconciliation from the list instead of repeating a click or submission. A missing reachable side list falls back to the normal Close control; its action is also paced. This is a UI-flow improvement, not stealth or a service-approval guarantee.

## Desktop university browser

`src-tauri/src/browser.rs` owns the embedded browser. Each tab is a child webview of the main window (Tauri `unstable` multi-webview) with the shared persistent profile `university-browser-v1` (macOS: one data-store identifier), so one sign-in serves every tab, pop-up and the private collection reader, and survives restarts. Main-frame navigation is limited to exact HTTPS university hosts; other links go to the system browser only without query or fragment. Frames inside a page (sign-in captchas, embedded players, `about:blank`) are not restricted: wry asks the navigation handler about every frame on macOS and Linux, so `browser/macos.rs` lets subframes pass before wry's handler, and `browser/linux.rs` decides at the main-frame response, the first point where WebKitGTK names the frame. University pages get the camera and microphone (`on_permission`); other pages are refused, and macOS still asks the student once through its privacy prompt (`Info.plist` usage strings, `Entitlements.plist`). The workspace receives only sanitized addresses, short status strings and page titles (sign-in pages are always "Sign in"). Remote webviews have no capability; workspace commands take the calling `Webview` and accept only the label `main`.

The workspace is tiled (`src/core/tiles.ts` over the shared `lava89-tiles` layout tree, installed from its GitHub release and pinned by SHA-512; saves from before it are migrated on load, `max: true` becoming `zoom: "max"`, with the original kept once under `zenrich-tiles-before-0.6.7`; `src/ui/tiles-state.ts`, saved in `localStorage`). Each tile showing a page reports its viewport, and one scheduler sends every shown tab with its rectangle in one `browser_layout { places: [{label, x, y, width, height}] }` call (CSS = logical pixels), only when something moved; the native side shows exactly those tabs there and hides the rest. An empty list hides them all (a menu, dialog, drawer or tab drag is open). New native tabs start hidden until a tile places them. macOS and Windows use `Webview::set_bounds`. On Linux, Tauri 2.12 packs child webviews into the window's GtkBox and ignores bounds, so `browser/linux.rs` moves the workspace view into a GtkOverlay once and allocates each tab its exact rectangle through `get-child-position`; remove it when Tauri positions Linux child webviews. A link that asks for a new window without a size (`target="_blank"`, plain `window.open(url)`) opens as a tab. Scripted pop-ups (`about:blank` first, or a requested size or position) stay separate windows, because OAuth/SAML flows need the opener relationship and Tauri satisfies `window.open` only with a window. The tab policy (which link shows an existing tab, which opens a new one, what is remembered for Reopen) is in `src/core/browser-tabs.ts`; state is polled every 500 ms by one shared store in `src/ui/browser-state.ts`, and the tiles follow it: closed tabs leave their tile, and tabs a page opened join the tile that shows a page.

## Reliability and costs

Core work is offline. Models are opt-in, downloaded once when browser caches survive, and reused. Unchanged notes do not re-embed. The study partner has explicit source selection, character/output caps, request timeout, and cancellation; no retry loops or hidden calls. The note editor saves after a short idle period and flushes pending changes on navigation. Imports are additive, validated, bounded, and transactional. Backups omit regenerable vectors and keys.

Storage is local, not encrypted, and is subject to browser/device lifecycle. Future improvements should prioritize durable recovery, accessibility, cross-device encrypted interchange, real-device performance measurements, and stable official integration surfaces before adding automations that act on institutional records.

## Study sessions

The extension background serializes private runtime-port requests between one armed workspace and one top-level Study tab. Sender IDs, exact origins, frame IDs, protocol versions, and schemas are checked. No public page-message channel or new host permission is introduced. Twenty-second heartbeats keep the worker connected. The workspace session is a module-level external store, so changing React routes does not destroy credentials or interrupt AI work.

`RunPlan` records the selected course, visible chapter order, origin, starting material, scope, and quiz setting. `RunCheckpoint` records material identity, processing stage, counters, pending reports, question fingerprint, cached validated answer, and per-profile retry state. `studyRuns` is a dedicated Dexie store, excluded from portable content backups. Counters merge monotonically. Every generation reserves an attempt before transport, and every submission saves `submitting` before clicking. A recovered submitting checkpoint can inspect an official result but cannot click Submit again.

In the desktop app, `src/study/desktop.ts` takes the broker's and the AI runtime's roles in the workspace. A quiz request from the page runner starts the private collector task `quizContext`, which prepares the preceding lecture and saves the exact request text on the run. The workspace checks that text against the question, its fingerprint and every connection's budget, then answers through `solveWithPool` and replies to the runner. Pause, Stop, a closed tab or a deleted key abort the request; the runner has no timeout while it waits.

Expected course navigation can automatically reacquire the same Study tab in the same armed session. An unexpected disconnect pauses. A browser/workspace restart creates a new session and requires explicit Resume with keys reentered. Stop aborts media, AI, countdowns, and retry timers. Keys are bound to individual profile IDs and normalized endpoints in memory; neither page scripts nor persisted runs receive them.

Free OpenRouter requests require the exact HTTPS base, chat protocol, and a `:free` model (or `openrouter/free`), with zero-price ceilings and no provider-side fallback. Gemini fallback requires an explicitly verified unbilled project and the free-eligible model preset. The pool retries only transient failures, preserves cooldowns across reconnects, and handles UTC/Pacific daily resets. Authentication, output validation, and academic-result failures stop. Output validation bounds model actions but cannot prove answers correct.


## 0.4 connection and resume ownership

`src/ai/credentials.ts` owns `zenrich-credentials`, a separate IndexedDB database with one endpoint-bound secret per connection ID. Dexie live queries observe updates from other windows. The ordinary `zenrich` database and portable exports never include keys. Memory restoration is passive; only an explicit workspace connection creates the Study controller port. Deleting or replacing an active credential invalidates its bound requests and stops related Study activity. Saving/deleting errors remain visible.

`src/ui/Connections.tsx` is shared by Settings and Study. The primary connection also serves ordinary AI questions; optional verified free profiles serve the Study pool. Speech credentials remain separate and session-only. Profile-local storage is explicitly disclosed as lacking an additional password or OS-keychain protection.

`settings.studyRunId` records the student's selected execution. A genuinely active run owns continuation across an expected navigation; otherwise the broker uses the selected matching-course run. If there is no selection, an unfinished run at a later known chapter is preferred over a later-created diagnostic run. Starting/resuming explicitly records the selection. No checkpoint is deleted or rewritten by UI migration. Course titles are optional for existing records.

The UI's state presentation distinguishes actual connected quota recovery from a disconnected saved waiting position. Restore does not schedule retries. Shared display helpers do not infer university completion from local counters.

## Review engine

Dexie version 6 adds decks and an optional deck index to the existing cards table. Unfiled cards retain their IDs, due dates and review counts. On first grading, an old day interval estimates stability at 90% retention and the previous review time is inferred from the due date. Cards without a day interval start in the new state. `core/scheduling.ts` uses [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) with deterministic previews, a ten-minute learning and relearning step, and a maximum interval of 3,650 days. Pass `settings.review?.retention` (0.70–0.97, default 0.90) as the fourth argument to both preview and grade.

`core/review.ts` provides deck operations and transactions. Pass all cards, a deck ID (null for unfiled, undefined for all), and the current time to `reviewQueue`. The result excludes archived cards and includes the next future due time. Grade using the displayed card snapshot and keep the returned card for undo. Changes in other tabs invalidate stale grades and undo attempts.

Workspace backups (version 3) preserve scheduling and remap deck and citation links on additive import. Versions 1 and 2 still import. `core/card-csv.ts` exchanges plain text using [Anki file headers](https://docs.ankiweb.net/importing/text-files.html#file-headers), with front, back, course and an optional deck name. Zenrich imports drafts into the chosen deck. CSV omits scheduling, citations, media and HTML rendering. Spreadsheet formula prefixes are escaped with an apostrophe on export.

`ai/cards.ts` suggests the configured external primary, including the last one saved before switching to local chat, then an external Study profile. With no suitable profile it returns undefined. The caller previews the selected provider and complete sources before explicitly calling `generateCards`. Local AI is an explicit option. One request produces drafts only. A citation binds the source ID and title to an exact passage checked against the selected text. This check cannot determine whether the answer is correct. Review drafts before calling `addCards`.
