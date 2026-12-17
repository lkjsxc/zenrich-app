# Zenrich 0.6.7

A local learning workspace for ZEN Study and ZEN Portal. English interface, system/light/dark appearance, no Zenrich server or account.

## Collect completed lectures and prepare a report prompt

1. On Linux, macOS or Windows, open ZEN Study in a Zenrich desktop tab and sign in. Keep that tab open. Desktop collection uses the bundled helper directly and needs no Edge extension or speech key.
2. Open **More tools → Collect courses**. Choose a saved course or paste its Study course link, then **Find completed materials**. Review and exclude sources.
3. Choose **Start collection**. Keep the workspace open. Video download, local audio extraction, Qwen3-ASR transcription, associated document extraction and report-instruction collection proceed sequentially. You may use other workspace sections. Opening the app alone never starts collection.
4. Choose a report in **Report prompt**. All selected saved text is combined, in course order, with source IDs, timestamps/pages and missing-source warnings. **Copy prompt**, **Save Markdown**, or **Save split files**. No AI service is called to assemble it, and no report is generated or submitted.

On restart choose **Resume**. Completed materials and local audio are reused. Re-discovering a course updates the existing collection. Stop cancels current and subsequent processing; completed text remains saved. A refused request, expired login, rate limit, full disk or disconnected helper pauses collection for an explicit retry.

Files live under `~/.zenrich/archives` (Windows: `%USERPROFILE%\.zenrich\archives`). Original documents and extracted audio are retained. Working video is deleted after verified audio extraction unless **Keep downloaded video** is selected. The first transcription downloads approximately 940 MB of pinned Qwen weights. The first image or scanned page that needs OCR downloads NDLOCR-Lite separately. Allow at least 1.5 GB plus room for course files. Full desktop packages include the helper and need no manually installed Python, Node or Docker.

The built-in browser performs authenticated, sequential GET requests using the same profile as your tabs. Cookies and signed media URLs stay inside the browser. The helper receives file bytes, never login credentials. MP4 is preferred; unencrypted on-demand HLS is supported. No player/progress changes, DRM bypass or report submission are part of collection. Image/scanned-document text is machine recognition and should be reviewed. Individual browser-processed PDFs/images currently have a 50 MB limit; streamed lecture videos do not share that limit.

To collect through the Edge extension on macOS or Windows, open **Settings → Zenrich in Microsoft Edge → Enable for Edge** in the desktop app once for your extension ID. Follow steps 2–4 in the signed-in Edge extension workspace. Keep the installed extension folder in place when updating.

While reading a Study or Portal page in a desktop tab, the **Save to Library** button in the toolbar saves the selected passage or a bookmark of the page as a Library note. It includes a video's playback position and, if you choose one, a deadline task. The app reads the page from a separate script world that the page cannot reach. Sign-in pages are never saved.

On mobile or the Web app use **Import collection** to open an exported collection JSON, read text in Library, choose sources and save prompts. Original media files are not embedded in this text export. Full-text search replaces EmbeddingGemma.

Built for ZEN University students. Independent of the university and its services.

Zenrich brings together planning, notes, readings, lecture search, review cards, and an optional AI study partner. Everything useful starts on your device. There is no Zenrich account, hosted backend, analytics, or required AI subscription.

## Choose how you use it

| Edition | What you need | Best for |
| --- | --- | --- |
| Web / installed PWA | A modern browser; HTTPS static hosting or localhost | Desktop and mobile, no installation tooling |
| Edge / Chrome extension | Load the packaged extension | A complete offline workspace plus on-page capture, no Node or Docker |
| Desktop | Desktop installer, or build with Tauri | Native file saving and direct AI connections without browser CORS restrictions |
| Userscript companion | Tampermonkey or another compatible manager | Capture from university pages into portable JSON files |
| Local development | Node 24+ | Work on the source or serve the web workspace locally |
| Docker | Docker Compose | An optional local web server; no database service |

The web workspace, extension, and desktop app each have their own local storage. Use **Settings → Export workspace** to move work between them. There is no automatic sync. On mobile, use the web app and manual imports; extension availability depends on the browser. A local desktop server is not automatically reachable from a phone.

## Start locally

```sh
npm ci
npm run dev
```

Open **http://127.0.0.1:4173** in Microsoft Edge. For a production build:

```sh
npm run check
npm test
npm run build
npm run preview
npm run package
```

The `release/` folder contains the web ZIP, extension ZIP, userscript, and SHA-256 checksums. Serve the unpacked web ZIP over HTTPS or localhost; opening `index.html` as a file is unsupported. PWA assets work offline after the first successful load. Model files are downloaded separately on demand and cached by the browser; available storage and browser eviction policies still apply.

Web updates show a notice and wait until you close every Zenrich tab or installed-app window. Finish and save your work, then reopen to apply the update. Updates never force an active workspace to reload. The extension and desktop editions are updated through their installation process.

With Docker: `docker compose up --build`, then visit the same local address. The container serves only static assets. Your workspace remains in the browser.

## Your toolkit

- **Today:** your chosen saved course position, nearby deadlines, and recent materials. Production workspaces contain no seeded activity.
- **Planner:** personal and university deadlines, completion, course labels, and calendar `.ics` export.
- **Archive:** browse saved course materials, or find and restore archived notes, tasks, and review cards. Choose **Collect courses** under More tools to collect more.
- **Library:** automatically saved notes, source links, pins, Markdown export, text/PDF/subtitle imports, full-text keyword search. Scanned PDF pages and PNG/JPEG/WebP/BMP images have on-device Japanese/English OCR.
- **Review:** question/answer cards in decks with FSRS spaced repetition. Each grade shows when the card returns; Space, 1–4 and Ctrl+Z work during a session. **Make cards from pages** suggests cited cards from Library pages on your online service or, when chosen, this computer; nothing is added until you keep it. Import CSV or Anki text, export CSV, and set the remembering target in Settings.
- **Transcripts & materials:** import audio, transcribe it through a saved speech connection, resume completed sections, and extract PDF/image text into the same Library.
- **AI assistant:** explain, connect, question, outline or summarize selected sources, with cited points and a preview of exactly what is sent. A Library page has its own **Summarize** button with Short, Medium or Detailed length and Japanese or English output.
- **Study autopilot:** course-wide playback and short-quiz answering, saved checkpoints, and verified free-provider fallback in the Edge extension.
- **Focus:** a quiet timer. Keep this view open; it does not run a background notification service.
- **Customize tools:** enable only the modules you want. Disabling a module preserves its data.

## Study courses and deadlines

In the desktop app and the signed-in browser extension, Zenrich periodically reads the available course catalogue and report deadlines from ZEN Study. Planner shows the last successful update and offers a manual refresh. If Study cannot be reached or the session expires, existing tasks remain available; sign in and refresh again. Course collection also keeps the option to paste a Study course link. Updating the catalogue or deadlines does not start playback, collection, or submissions.

## Audio and document import

In **Transcripts**, choose **Import audio**, label its course, then **Transcribe audio**. The desktop app and desktop Edge use the bundled native helper automatically for local speech processing. Advanced settings retain compatible `/audio/transcriptions` services for other platforms. Speech credentials remain separate from Study/chat keys and are excluded from backups. Saving or restoring a connection never sends audio.

Use **Import document or image** for PDF text and Japanese/English OCR. Saved results are editable in Library. Automatic course collection uses NDLOCR-Lite first for images and scanned pages, with Tesseract fallback. Manual imports use bundled Tesseract. Tables, handwriting, formulas and names need review. Manual audio/document imports currently allow 50 MB files; the native course collector streams videos without that file limit. Remote speech endpoints may charge and are never selected automatically for course collection.

## Choosing AI for Zenrich

On desktop and Edge, Zenrich handles everyday tasks like chat, lecture summaries, and supported Study questions with local AI after a one-time model and runtime download of about 5.1 GB. It keeps source text on your device, uses no API key, and never automatically falls back to the cloud. You can choose an external provider anytime, including on web, which sends selected content to that provider. Flashcard deck generation is the planned exception, designed to default to a strong external provider.

## Local AI

New desktop and Edge profiles default to a local NVIDIA Nemotron 3.5 Bolt E4B connection for the assistant and supported Study tasks. Existing connections are preserved. Set it up in **Settings → AI and transcription** with one **Download (5.1 GB)**; the AI assistant offers the same button before the first question. See [local AI](docs/local-ai.md). The same section can download the local transcription model (about 940 MB) ahead of the first transcript. Generation stays on the device and uses no provider key. Selecting local also disables automatic cloud fallback.

## Bring your own AI

Configure an API format, base URL, and model ID in Settings. Supported formats: OpenAI-compatible Chat Completions, OpenAI Responses, Gemini GenerateContent, and Anthropic Messages. Ollama and LM Studio can be used through their compatible local endpoints. Compatibility means the endpoint implements that protocol; not every vendor or every model supports the same parameters.

Use **Save connection** to keep its settings and key in this browser profile. Settings and Study share the same connection manager. Keys are held in a dedicated IndexedDB database, separate from learning data, bound to the connection ID and normalized API endpoint. Changing the endpoint requires a matching key. Saved secrets are never redisplayed; leave the replacement field blank to keep an existing key. **Use for this session** keeps a newly entered key in memory. In the extension, an explicitly started Study run also holds it in its private background runtime until that runtime closes; closing the workspace does not interrupt the active run. Keys are never forwarded to the university page.

This storage has no additional password and is **not an OS keychain**: anyone with access to the browser profile may use a saved key. Keys are excluded from exports and never injected into university pages. **Delete key** clears the saved and in-memory key and stops related Study activity; changes propagate to other open workspaces on the same origin. A storage failure is shown instead of reporting a successful save or deletion. There is no credential sync between devices, browser profiles, web/extension editions, or desktop apps.

Restoring a saved key does not send a request or arm Study. The extension prepares its saved connections automatically; **Start** or **Resume** is still required. Speech-transcription settings and keys are saved separately from the chat/Study connection; restoring them never starts recognition.

 Source text goes only to the endpoint you choose, after an explicit send or while an explicitly enabled Study autopilot session is running. Requests have a source-character budget, output-token cap, and cancellation. Study partner does not retry automatically. Study autopilot retries only temporary provider failures within a durable run budget; it has no model tool calls. Token caps bound output length, not total monetary cost.

Browser editions require the provider to allow browser CORS requests. Do not disable browser security to bypass that restriction. Use the desktop edition or an explicitly configured local provider when needed. Browser private-network prompts may also apply to localhost. Provider data retention and charges are controlled by that provider.

## University companion

The extension and userscript run only on `nnn.ed.nico`, `www.nnn.ed.nico`, and `portal.zen.ac.jp`. Open the small Zenrich controller, then choose **Save page** to save a selected passage or bookmark, include the current native video position, create a deadline, or adjust paragraph spacing. Study controls occupy a separate tab; connection settings and long history stay in the workspace. The extension saves into its own workspace. The userscript downloads a capture JSON; import it in Settings.

The companion does not intercept university requests, read cookies, download protected streams, fabricate watch progress, submit reports or exams, change enrolment, or disguise itself as an official client. Its optional Study autopilot plays actual videos and can answer and submit supported short quizzes through visible controls after an explicit start. No third-party tool can guarantee how an institution will classify its use; follow the university's current rules.

### Edge extension

1. Build and unpack `release/zenrich-extension.zip` into a permanent folder.
2. Open `edge://extensions`, enable developer mode, and choose **Load unpacked**.
3. Select the folder containing `manifest.json`.
4. Open the extension's workspace from its toolbar button.
5. Open a supported university page and use the Zenrich button.

Loading an unpacked extension is a development install, not an Edge Add-ons approval. Keep the folder; reloading after an update uses the same folder. Production marketplace publication and code signing are separate release steps.

### Study autopilot (Edge extension)

1. In the extension workspace, enable **Study autopilot** in **Customize tools**. For external AI, configure OpenRouter with a working `:free` model and **free-only** enabled. The verified model at release testing was `nvidia/nemotron-3-ultra-550b-a55b:free`; availability may change.
2. For OpenRouter, choose **Online service** and save its API key in **Settings → AI and transcription** or **Study → Manage connections**. Choose **Start** or **Resume** in the Study panel. Before each quiz, Zenrich identifies the nearest preceding lecture in the same chapter by official material ID and order, then includes its transcript and attached materials. Saved text (including Library edits) is reused; missing audio/documents are collected with the local helper before answering. Optional additional notes are saved under **Study → What is sent to the AI → Add your own notes**. The question, complete source text and source names go to the configured free AI connection. Review the sources and request text in Study.
3. On Study, open a chapter's material list and the Zenrich panel. Check that page and extension versions match. Expand **Start a new run**, refresh the material list, and adjust the suggested starting position if needed. Choose **End of this course** (default) or **End of this chapter**, then start. To continue an existing run, select it under **Study → Saved positions**, and choose **Resume saved run** in the companion. Zenrich closes an open material using Study’s normal control if needed, returns to the saved chapter, and checks Study’s current completion markers before continuing from unfinished material. A pending quiz submission is never submitted again automatically; if its result cannot be confirmed, review it manually. This selection is retained even when newer diagnostic runs exist.
4. Keep the ZEN Study tab open. You may switch tabs, use other applications, or close the Zenrich workspace. The runner reads chapter order from the course page once when preparing a new course run, returns to the selected material, and uses official **Next** controls between chapters. Within a chapter it opens the next unlocked material directly from the visible side list when that button is reachable, without closing the player first. If the layout has no accessible side list, it uses the ordinary Close control; chapter-end navigation also uses the list. No hidden/inert controls or overlays are bypassed. It never assumes a particular chapter count. Reports stay unsubmitted and are listed for manual review. An official prerequisite lock pauses the run.
5. If a direct material transition is interrupted before its destination is confirmed, resume to close the material and reconcile that checkpoint against the list. Completed counts are retained and the previous quiz is not resubmitted. Fewer page transitions do not imply university approval or immunity from automated-client detection.

Videos play through the normal player. The runner waits for the official watched indicator before moving on. Short quizzes use visible native radio/checkbox/text controls; structured AI answers are checked, shown for five seconds, and submitted once. A passing official result is required. Completed materials with visible markers are skipped; previously passed quiz result pages are closed without resubmission. A missing completion marker may require opening the material to inspect its result. Unknown formats, diagrams, uncertain answers, authentication failures, incorrect answers, and official locks pause for review.

Opening materials, submitting answers, and moving between pages share a **minimum 10-second interval**, saved across pauses, reloads, and new runs in the same course. This limits bursts; it is not a university-approved request rate or a guarantee against detection or account restrictions. Completion checks poll the already-rendered local page; they do not fetch university endpoints. The app does not spoof browser identity, patch authentication/trust checks, or change playback time to fabricate progress. Do not use completed-course traversal as a live stress test. University rules and access controls still apply.

**Pause** retains the current stage. **Stop** also cancels video playback, lecture collection/transcription, pending AI work, the submission countdown, and any scheduled retry. Switching tabs or closing the workspace does not stop Study. Controls remain available in the Study page companion. After a manual reload, lost runtime, browser restart or computer sleep, review the saved position and resume explicitly; saved keys are restored and expired/session-only keys may need re-entry. The runner checks official state, including an unconfirmed previous submission, before acting. It will not submit an uncertain previous attempt again. Expected course-navigation reloads continue automatically within the same armed workspace session and Study tab.

Lecture preparation requires the desktop local helper when text is missing; cached text does not. If the preceding lecture is not officially watched, cannot be identified, has unavailable attachments, or the complete question and sources exceed any configured Study connection's character budget, the run pauses before AI generation. Text is never silently truncated and an older lecture is never substituted. Review the message, fix the source or budget, then resume. Unsubmitted answers from earlier runs are regenerated with the lecture context; uncertain previous submissions are still never repeated.

The extension uses one offscreen document for HTML/PDF/image extraction, OCR workers, and the active Study session. Only the active Study tab is temporarily protected from automatic discard. Browser shutdown, closing the Study tab and computer sleep are not background execution environments. If Edge's sleeping-tabs or energy-saving settings freeze Study, add `nnn.ed.nico` and `www.nnn.ed.nico` to the sites that should never sleep; Zenrich does not change browser-wide settings. The native helper receives file bytes and, when using local AI, the model instructions and question with selected sources. University cookies and provider keys stay in the browser.

Each run has durable limits of **1,000 materials and 500 attempted AI generations**. Reconnecting or waiting does not reset those counters. Checkpoints and unsubmitted report titles are stored separately in the extension's IndexedDB; ordinary workspace backups exclude this execution history and all credentials. Deleting browser extension data removes it.

### Free connections and recovery

In the external free pool, OpenRouter is the primary connection. Its requests use zero-price ceilings and disable provider-side paid fallback. Optional Gemini fallback requires a dedicated project verified in AI Studio as **Free tier with no linked billing account**. Enter that project ID under **Manage connections → Free fallback connection**, then enter its dedicated key. The preset is `gemini-3.8-flash`. A Tier 1 project is not eligible, even with no current spend or credits. Configuration records the user's verification; it cannot independently audit future billing changes. Remove or disarm the connection before changing its billing status.

Only temporary network, timeout, 429, 502, 503, and 504 failures retry. Another eligible free connection is tried first. The server's retry instruction takes priority; otherwise a connection waits 1, 5, and 15 minutes, with three retries. If these retries are exhausted, it remains unavailable until the next provider day before rechecking. Daily allowance failures wait until the provider's reset: UTC for OpenRouter, Pacific time (including daylight saving changes) for Gemini. Waiting and retry counters persist in the checkpoint. Authentication, invalid/uncertain answers, and failed official results do not switch models endlessly. No paid connection is selected automatically.

Quota references: [OpenRouter limits](https://openrouter.ai/docs/api_reference/limits), [Gemini limits](https://ai.google.dev/gemini-api/docs/rate-limits), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing). Free-service availability is not guaranteed. The browser and ZEN Study tab must remain open for automatic recovery; the workspace may be closed. After shutdown, resume explicitly.

The userscript remains a capture companion. Durable course automation and quiz AI require the extension. Web, mobile, and desktop workspaces do not control university tabs.

## University pages inside the desktop app

In the desktop app, **ZEN Study** and **ZEN Portal** under University in the sidebar open as tabs inside the Zenrich window. The workspace is tiled: put a lecture beside your notes or deadlines, each tile with its own tabs. Drag a tab onto another tile or to a tile's edge to split it, drag the line between tiles to resize, or use a tile's **…** menu (New tile on the right, Maximize tile and more). **Settings → Tiles and tabs** arranges the open tabs in one step (One tile, Page beside tools, Study day) and chooses where new tabs open. In a narrow window one tile shows every tab. The sidebar's collapse button turns it into an icon rail for more page width. Sign in once; the sign-in is kept in Zenrich's own browser profile on this computer and shared by all tabs. Opening Study or Portal again shows the tab you already have, so you keep your place; saved chapters open in a new tab. The New tab page offers saved chapters and the pages that were open last time. Addresses are shown without sign-in details, links to other sites open in your system browser, and downloads go to `Downloads/Zenrich`. When a page saves a PDF, Office document, image or text file, choose **Import into Library** in the notice above the page to save its text, as with Import document. Links that a page opens in a new window open as a new tab; only sign-in pop-ups open as small separate windows. ZEN Portal starts at the university's sign-in entry. Camera and microphone settings work on ZEN pages; macOS asks once for permission. Helpers open beside the page from the toolbar, one at a time: **Study**, **Save** (a selected passage or a bookmark, with a video's playback position and an optional deadline) and **Transcript**.

### Study in the desktop app

Open a chapter's material list in a Zenrich tab and choose **Study** in the toolbar; the Study helper opens beside the page. Choose **End of this course** or **End of this chapter** and the starting material, then **Start new run**; to continue, choose **Resume saved run**. The same runner as the Edge extension drives the page: videos play through the official player at normal speed, the official watched indicator is awaited, completed materials are skipped, chapter order comes from the course page, and the **minimum 10-second interval** between page actions, saved positions, reconciliation on resume and the 1,000-material limit all apply unchanged. Reports stay unsubmitted.

**Save transcripts as you go** (on by default, in the **Transcript** helper and on the Study page) transcribes each lecture as the run finishes it. After every finished video, Zenrich waits about 20 seconds, then reads the course again from Study in the background. Study's own completion marks decide what is finished. Finished lectures of the course that are not yet in Library (including ones finished before this run) are downloaded, transcribed on this computer with the bundled Qwen3-ASR helper, and saved to Library. The collection appears in **Archive**, where your exclusions and finished text are kept. Only one background pass runs at a time. Starting or resuming a run takes priority: the pass stops with its finished work saved and continues after the next completion. The first transcript downloads about 1 GB of speech models. Turn the option off to only play videos.

Quizzes are not answered in the desktop app: the run stops before each one with a message. Answer it on the page yourself, then choose **Resume saved run**; Zenrich checks Study's completion marker and never submits for you. AI quiz answering remains in the Edge extension only.

In the desktop app, **Transcripts** also transcribes an imported recording with the same local helper (no speech connection or key). **Planner** keeps Study deadlines up to date, and **Archive** refreshes the course list, through the same signed-in Zenrich browser profile. Nothing is read until a ZEN Study tab is open and past sign-in, or an earlier read succeeded. After that, deadlines are refreshed every 6 hours and courses every day while the app is open.

The runner lives in Zenrich's own isolated JavaScript world of that tab: the page cannot see or call it, and university pages still have no access to Zenrich. Keep the tab open and shown in the Browser while a run plays: closing the Study panel does not stop it, but a player may pause a video while its tab is hidden, and closing the tab, a manual reload or leaving the course pauses the run. Expected navigations between the course page and its chapters continue automatically. After the app restarts, a run that was active is shown as paused; resume it explicitly.

## Desktop builds

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) and Rust. Full desktop builds require the frozen local helper in `.cache/native-dist/zenrich-host/` and bundle its Python runtime and conversion dependencies. AI model weights are downloaded separately. See [the full build instructions](.github/workflows/ci.yml).

## Data and recovery

Your notes, tasks, review cards, audio, and course collections use IndexedDB. Backups include notes, tasks, cards with their decks, citations and schedules, imported audio, archive state, and collected course text; original course files remain on the collecting computer. Backups exclude credentials and provider settings. Backups are **not encrypted**. Store them like other private university files. Imports validate the format, size, dates, and required media, then add copies in one transaction. Existing synced Study deadlines are retained; re-importing other items creates duplicates. Browser-profile changes, clearing site data, uninstalling an extension, or storage eviction can remove local work: export regularly.

## Development and evidence

For isolated synthetic UI checks, run `npm run dev -- --port 4174`, then open `http://127.0.0.1:4174/qa.html`. This development entry adds synthetic records only on that isolated origin and is excluded from production builds. `?state=waiting`, `authentication`, `stopped`, `done`, or `paused` changes the synthetic saved state; `preparing`, `sources`, and `context-error` exercise lecture preparation and complete request previews. The companion fixture is `/tests/fixtures/controller.html`. Never use real course traversal as a stress test.

See [architecture](docs/ARCHITECTURE.md) and [third-party notices](THIRD_PARTY_NOTICES.md).

Apache-2.0. See [LICENSE](LICENSE). Distributed builds include dependency notices under `licenses/`. Model downloads have their own upstream licenses and are not embedded in the release archives.

## Background Study regression check

Run `npm run check`, `npm test`, and `npm run build`. The browser integration harness in `scripts/test-study-background.mjs` uses an isolated Chromium profile, the built extension, synthetic Study pages, and fake provider/native-helper boundaries. It never uses university sessions or real API keys. Install Playwright separately and pass its module path using `ZENRICH_PLAYWRIGHT_PATH`, or make `playwright` available to Node, then run `node scripts/test-study-background.mjs`. The default check keeps Study hidden with its workspace closed for over ten minutes; `ZENRICH_QA_DURATION_MS` can shorten local debugging runs. Browser background throttling remains enabled.

### Complete material extraction (0.6.2)

Material collection reads all HTML body regions (including static hidden pages), lazy/full-resolution images, inline PNG/JPEG/WebP/BMP images, CSS background images, iframe/embed/object documents and explicit downloads. Standard PDF.js viewer links resolve to the original PDF. Nested sources have depth/cycle limits. External hosts, JavaScript-only pagination/canvas viewers and unreadable sources stop with an explanation instead of treating the first visible page as the complete document.

Long images are OCRed in overlapping regions at their original resolution; region coordinates are included in the text. PDF extraction visits every page and uses OCR on pages with images, even when a heading provides a text layer. Native text is retained alongside OCR. OCR remains fallible: review handwriting, formulas, tables and illustrations against the original.

Manual imports and collected attachments share format detection based on file signatures, MIME types and download filenames. Supported formats: PDF; DOCX/PPTX/XLSX; ODT/ODP/ODS; PNG/JPEG/WebP/BMP; HTML/HTM/XHTML; TXT/Markdown/CSV/TSV/VTT/SRT/JSON/XML. Office extraction includes full document text, all slides in presentation order, speaker notes, all sheets/cells (including hidden sheets), embedded raster image OCR and related text parts. Spreadsheet values are stored/cached values, not a recalculated or visually formatted workbook. Legacy DOC/PPT/XLS, encrypted files, unsupported embedded objects and other image formats require a complete PDF or supported image export. Local HTML imports can read self-contained inline raster images; HTML with external attachments requires collection through Study or importing the complete files separately.

Limits fail explicitly: 50 MB per document, 500 PDF pages/slides/sheets, 100 OCR pages/images/regions, 150 MB expanded Office package, and two million extracted text characters. No tail is silently discarded. UTF-8, BOM-marked UTF-16 and Japanese Shift-JIS text exports are supported.

The ordinary AI assistant now previews and sends the full selected sources. If the question and full material exceed the configured source budget, sending is disabled with the required character count. Study uses the same no-truncation rule. Earlier collected document caches are re-extracted on the next collection/Study use, preserving existing notes in Library; saved audio transcripts are reused. Older manually imported notes cannot be rebuilt without the original files and should be re-imported when incomplete.

Regression checks: `npm test`, `npm run check`, `npm run build`. `scripts/test-document-import.mjs` verifies the built extension with actual bundled OCR on a 6,000-pixel-tall image (including the final region), self-contained HTML and a two-page PDF. `scripts/test-study-background.mjs` also verifies that the last HTML region and all regions of an embedded long image reach the actual offscreen-to-AI request while the workspace is closed. Its native transcription/OCR and AI endpoints are synthetic; it never submits to a real course.

### Reference-page compatibility (0.6.3)

Inert `noscript` fallbacks in the HTML head no longer become document attachments when the browser parser moves their children into the body. This fixes course references with Google Tag Manager fallback frames while retaining every signed Study CDN image. The supported material hosts remain unchanged. Unsupported-source errors now identify the origin without exposing signed query parameters. Failed collections retry normally on Resume; completed audio is reused.
