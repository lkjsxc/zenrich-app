# Zenrich 0.6.16

Zenrich 0.6.16 is a desktop learning workspace for ZEN Study and ZEN Portal, independent of ZEN University. [This release](https://github.com/lkjsxc/zenrich-app/releases/latest) distributes desktop installers only.

## Collect completed lectures and prepare a report prompt

1. On Linux, macOS or Windows, open ZEN Study in a Zenrich desktop tab and sign in. Keep that tab open. Desktop collection uses the bundled helper directly and needs no Edge extension or speech key.
2. Open **More tools → Collect courses**. Choose a saved course or paste its Study course link, then **Find completed materials**. Review and exclude sources.
3. Choose **Start collection**. Keep the workspace open. Video download, local audio extraction, Qwen3-ASR transcription, associated document extraction and report-instruction collection proceed sequentially. You may use other workspace sections. Opening the app alone never starts collection.
4. Choose a report in **Report prompt**. All selected saved text is combined, in course order, with source IDs, timestamps/pages and missing-source warnings. **Copy prompt**, **Save Markdown**, or **Save split files**. No AI service is called to assemble it, and no report is generated or submitted.

On restart choose **Resume**. Completed materials and local audio are reused. Re-discovering a course updates the existing collection. Stop cancels current and subsequent processing; completed text remains saved. A refused request, expired login, rate limit, full disk or disconnected helper pauses collection for an explicit retry.

Files live under `~/.zenrich/archives` (Windows: `%USERPROFILE%\.zenrich\archives`). Original documents and extracted audio are retained. Working video is deleted after verified audio extraction unless **Keep downloaded video** is selected. The first transcription downloads approximately 940 MB of pinned Qwen weights. The first image or scanned page that needs OCR downloads NDLOCR-Lite separately. Allow at least 1.5 GB plus room for course files. Full desktop packages include the helper and need no manually installed Python, Node or Docker.

The built-in browser performs authenticated, sequential GET requests using the same profile as your tabs. The sign-in cookie goes only to Study's pages and API (`www`, `nnn` and `api.nnn.ed.nico`); signed media and attachment addresses on Study's CDN are read without cookies, because that is the only way the CDN allows them. Cookies and signed media URLs stay inside the browser. The helper receives file bytes, never login credentials. MP4 is preferred; unencrypted on-demand HLS is supported. No player/progress changes, DRM bypass or report submission are part of collection. Image/scanned-document text is machine recognition and should be reviewed. Individual browser-processed PDFs/images currently have a 50 MB limit; streamed lecture videos do not share that limit.

While reading a Study or Portal page in a desktop tab, the **Save to Library** button in the toolbar saves the selected passage or a bookmark of the page as a Library note. It includes a video's playback position and, if you choose one, a deadline task. The app reads the page from a separate script world that the page cannot reach. Sign-in pages are never saved.

## Your toolkit

- **Today:** your chosen saved course position, nearby deadlines, and recent materials. Production workspaces contain no seeded activity.
- **Planner:** personal and university deadlines, completion, course labels, and calendar `.ics` export.
- **Archive:** browse saved course materials, or find and restore archived notes, tasks, and review cards. Choose **Collect courses** under More tools to collect more.
- **Library:** automatically saved notes, source links, pins, Markdown export, text/PDF/subtitle imports, full-text keyword search. Scanned PDF pages and PNG/JPEG/WebP/BMP images have on-device Japanese/English OCR.
- **Review:** question/answer cards in decks with FSRS spaced repetition. Each grade shows when the card returns; Space, 1–4 and Ctrl+Z work during a session. **Make cards from pages** suggests cited cards from Library pages where Settings says AI runs (this computer or your online service); you can pick the other one on Make cards. Nothing is added until you keep it. Import CSV or Anki text, export CSV, and set the remembering target in Settings.
- **Transcripts & materials:** import audio, transcribe it through a saved speech connection, resume completed sections, and extract PDF/image text into the same Library.
- **AI assistant:** a chat about your courses, run by an embedded [Pi](https://github.com/earendil-works/pi) agent. You don't need to pick sources first: it starts from the lecture open in a ZEN Study tab and any pages you pinned, then searches and reads your other Library pages itself. You watch each lookup as it happens and the answer as it is written. While it works, **Enter** steers the answer, **Alt+Enter** queues a follow-up and **Esc** stops at once. Citations name exact lines (`S1 L12–L18`); a checked citation was read for that answer, and clicking any citation opens the page beside the chat with those lines highlighted, even after the page was edited. **Compact** keeps only the recent part of a long conversation; **New session** starts over. **Review the instructions, tools and what can be read** shows the instruction, the read-only tools and the pages in scope before sending. **Summarize** condenses sources you choose. A Library page also has its own **Summarize** button, with Short, Medium or Detailed length and Japanese or English output.
- **Focus:** a quiet timer. Keep this view open; it does not run a background notification service.
- **Customize tools:** enable only the modules you want. Disabling a module preserves its data.

## Study courses and deadlines

In the desktop app, Zenrich periodically reads the available course catalogue and report deadlines from ZEN Study. Planner shows the last successful update and offers a manual refresh. If Study cannot be reached or the session expires, existing tasks remain available; sign in and refresh again. Course collection also keeps the option to paste a Study course link. Updating the catalogue or deadlines does not start playback, collection, or submissions.

## Audio and document import

In **Transcripts**, choose **Import audio**, label its course, then **Transcribe audio**. The desktop app uses the bundled native helper automatically for local speech processing. Advanced settings retain compatible `/audio/transcriptions` services for other platforms. Speech credentials remain separate from Study/chat keys and are excluded from backups. Saving or restoring a connection never sends audio.

Use **Import document or image** for PDF text and Japanese/English OCR. Saved results are editable in Library. Automatic course collection uses NDLOCR-Lite first for images and scanned pages, with Tesseract fallback. Manual imports use bundled Tesseract. Tables, handwriting, formulas and names need review. Manual audio/document imports currently allow 50 MB files; the native course collector streams videos without that file limit. Remote speech endpoints may charge and are never selected automatically for course collection.

## Choosing AI for Zenrich

On desktop, Zenrich handles everyday tasks like chat, lecture summaries, and supported Study questions with local AI after a one-time model and runtime download of about 5.1 GB. It keeps source text on your device, uses no API key, and never automatically falls back to the cloud. You can choose an external provider anytime, including on web, which sends selected content to that provider. Making cards follows the same choice. After you choose **This computer**, Make cards sends pages to an online service only when you pick it on Make cards, and only for that visit. **Settings → AI and transcription** opens with **Where each feature runs**: one line per feature (AI assistant and summaries, Study quiz answers, making cards, lecture transcripts) naming this computer or the online service, what it sends online, and what still needs setting up. Course collection and Study always transcribe on this computer; a remote speech connection applies only to imported recordings.

## Local AI

New desktop profiles default to a local NVIDIA Nemotron 3.5 Bolt E4B connection for the assistant and supported Study tasks. Existing connections are preserved. Set it up in **Settings → AI and transcription** with one **Download (5.1 GB)**; the AI assistant offers the same button before the first question. See [local AI](docs/local-ai.md). The same section can download the local transcription model (about 940 MB) ahead of the first transcript. Generation stays on the device and uses no provider key. Selecting local also disables automatic cloud fallback.

## Bring your own AI

Configure an API format, base URL, and model ID in Settings. Supported formats: OpenAI-compatible Chat Completions, OpenAI Responses, Gemini GenerateContent, and Anthropic Messages. Ollama and LM Studio can be used through their compatible local endpoints. Compatibility means the endpoint implements that protocol; not every vendor or every model supports the same parameters.

Use **Save connection** to keep its settings and key in this browser profile. Settings and Study share the same connection manager. Keys are held in a dedicated IndexedDB database, separate from learning data, bound to the connection ID and normalized API endpoint. Changing the endpoint requires a matching key. Saved secrets are never redisplayed; leave the replacement field blank to keep an existing key. **Use for this session** keeps a newly entered key in memory. In the extension, an explicitly started Study run also holds it in its private background runtime until that runtime closes; closing the workspace does not interrupt the active run. Keys are never forwarded to the university page.

This storage has no additional password and is **not an OS keychain**: anyone with access to the browser profile may use a saved key. Keys are excluded from exports and never injected into university pages. **Delete key** clears the saved and in-memory key and stops related Study activity; changes propagate to other open workspaces on the same origin. A storage failure is shown instead of reporting a successful save or deletion. There is no credential sync between devices, browser profiles, web/extension editions, or desktop apps.

Restoring a saved key does not send a request or arm Study. Speech-transcription settings and keys are saved separately from the chat/Study connection; restoring them never starts recognition.

 Source text goes only to the endpoint you choose, after an explicit send or while an explicitly enabled Study autopilot session is running. Requests have a source-character budget, output-token cap, and cancellation. Study partner does not retry automatically. Study autopilot retries only temporary provider failures within a durable run budget; it has no model tool calls. Token caps bound output length, not total monetary cost.

Browser editions require the provider to allow browser CORS requests. Do not disable browser security to bypass that restriction. Use the desktop edition or an explicitly configured local provider when needed. Browser private-network prompts may also apply to localhost. Provider data retention and charges are controlled by that provider.

## University pages inside the desktop app

In the desktop app, **ZEN Study** and **ZEN Portal** under University in the sidebar open as tabs inside the Zenrich window. The workspace is tiled: put a lecture beside your notes or deadlines, each tile with its own tabs. Drag a tab onto another tile or to a tile's edge to split it, drag the line between tiles to resize, or use a tile's **…** menu (New tile on the right, Maximize tile and more). **Settings → Tiles and tabs** arranges the open tabs in one step (One tile, Page beside tools, Study day) and chooses where new tabs open. In a narrow window one tile shows every tab. The sidebar's collapse button turns it into an icon rail for more page width. Sign in once; the sign-in is kept in Zenrich's own browser profile on this computer and shared by all tabs. Opening Study or Portal again shows the tab you already have, so you keep your place; saved chapters open in a new tab. The New tab page offers saved chapters and the pages that were open last time. Addresses are shown without sign-in details, links to other sites open in your system browser, and downloads go to `Downloads/Zenrich`. When a page saves a PDF, Office document, image or text file, choose **Import into Library** in the notice above the page to save its text, as with Import document. Links that a page opens in a new window open as a new tab; only sign-in pop-ups open as small separate windows. ZEN Portal starts at the university's sign-in entry. Camera and microphone settings work on ZEN pages; macOS asks once for permission. Helpers open beside the page from the toolbar, one at a time: **Study**, **Save** (a selected passage or a bookmark, with a video's playback position and an optional deadline) and **Transcript**.

### Study in the desktop app

Open a chapter's material list in a Zenrich tab and choose **Auto-study** in the toolbar of that Study page. One click starts from the first unfinished material and runs to the end of the course. When the course has a saved run, the same button reads **Resume auto-study**, and while a run plays it reads **Pause**. The Study helper opens beside the page with the run's progress. Its **Start auto-study** button is at the top, and **Choose where it starts and stops** sets the scope (end of this course or chapter) and the starting material. The same runner as the Edge extension drives the page: videos play through the official player at normal speed, the official watched indicator is awaited, completed materials are skipped, chapter order comes from the course page, and the **minimum 10-second interval** between page actions, saved positions, reconciliation on resume and the 1,000-material limit all apply unchanged. Reports stay unsubmitted.

**Save transcripts as you go** (on by default, in the **Transcript** helper and on the Study page) transcribes each lecture as the run finishes it. After every finished video, Zenrich waits about 20 seconds, then reads the course again from Study in the background. Study's own completion marks decide what is finished. Finished lectures of the course that are not yet in Library (including ones finished before this run) are downloaded, transcribed on this computer with the bundled Qwen3-ASR helper, and saved to Library. The collection appears in **Archive**, where your exclusions and finished text are kept. Only one background pass runs at a time. Starting or resuming a run takes priority: the pass stops with its finished work saved and continues after the next completion. The first transcript downloads about 1 GB of speech models. Turn the option off to only play videos.

**Answer quizzes with AI** (on by default, in the **Study** helper and on the Study page) answers each short confirmation quiz as the run reaches it, so the run continues to the next lecture. Zenrich first reads the preceding lecture and its attached materials from Study, transcribing the lecture on this computer if Library does not have it yet, and sends the question with that text to your Study connection: local AI on this computer by default, or a verified free online connection. The answer is filled in, shown for 5 seconds, and checked once with the page's own answer button. If Study is still redrawing the question after saving the choice, Zenrich waits up to 30 seconds for it to settle before checking. A single-choice quiz never stops the run:
- If the AI is unsure, its best choice is used.
- If the lecture exceeds the connection's source budget, the passages most related to the question are sent instead.
- If no usable answer arrives (AI not set up, an error, a timeout, an unreadable reply, every free connection cooling down), Zenrich picks the choice whose wording best matches the lecture text.

Each such answer is listed under **Answers to check** in the Study helper. A written or checkbox answer the AI cannot give, a failed result, or a question with a diagram or formula still pauses the run: answer that quiz on the page yourself, then choose **Resume saved run**. With the option off, the run stops before every quiz in the same way. Reports and exams are never answered or submitted.

In the desktop app, **Transcripts** also transcribes an imported recording with the same local helper (no speech connection or key). **Planner** keeps Study deadlines up to date, and **Archive** refreshes the course list, through the same signed-in Zenrich browser profile. Nothing is read until a ZEN Study tab is open and past sign-in, or an earlier read succeeded. After that, deadlines are refreshed every 6 hours and courses every day while the app is open.

The runner lives in Zenrich's own isolated JavaScript world of that tab: the page cannot see or call it, and university pages still have no access to Zenrich. Keep the tab open and shown in the Browser while a run plays: closing the Study panel does not stop it, but a player may pause a video while its tab is hidden, and closing the tab, a manual reload or leaving the course pauses the run. Expected navigations between the course page and its chapters continue automatically. After the app restarts, a run that was active is shown as paused; resume it explicitly.

## Desktop builds

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) and Rust. Full desktop builds require the frozen local helper in `.cache/native-dist/zenrich-host/` and bundle its Python runtime and conversion dependencies. AI model weights are downloaded separately. See [the full build instructions](.github/workflows/ci.yml).

## Data and recovery

Your notes, tasks, review cards, audio, and course collections use IndexedDB. Backups include notes, tasks, cards with their decks, citations and schedules, imported audio, archive state, and collected course text; original course files remain on the collecting computer. Backups exclude credentials and provider settings. Backups are **not encrypted**. Store them like other private university files. Imports validate the format, size, dates, and required media, then add copies in one transaction. Existing synced Study deadlines are retained; re-importing other items creates duplicates. Browser-profile changes, clearing site data, uninstalling an extension, or storage eviction can remove local work: export regularly.

## Development and evidence

For isolated synthetic UI checks, run `npm run dev -- --port 4174`, then open `http://127.0.0.1:4174/qa.html`. This development entry adds synthetic records only on that isolated origin and is excluded from production builds. `?state=waiting`, `authentication`, `stopped`, `done`, or `paused` changes the synthetic saved state; `preparing`, `sources`, and `context-error` exercise lecture preparation and complete request previews. `?chat=mock` (add `&desktop` for an open lecture) points the AI assistant at a scripted streaming provider; start it first with `node tests/fixtures/assistant-mock.mjs`. The companion fixture is `/tests/fixtures/controller.html`. Never use real course traversal as a stress test.

See [architecture](docs/ARCHITECTURE.md) and [third-party notices](THIRD_PARTY_NOTICES.md).

Apache-2.0. See [LICENSE](LICENSE). Distributed builds include dependency notices under `licenses/`. Model downloads have their own upstream licenses and are not embedded in the release archives.

### Complete material extraction (0.6.2)

Material collection reads all HTML body regions (including static hidden pages), lazy/full-resolution images, inline PNG/JPEG/WebP/BMP images, CSS background images, iframe/embed/object documents and explicit downloads. Standard PDF.js viewer links resolve to the original PDF. Nested sources have depth/cycle limits. External hosts, JavaScript-only pagination/canvas viewers and unreadable sources stop with an explanation instead of treating the first visible page as the complete document.

Long images are OCRed in overlapping regions at their original resolution; region coordinates are included in the text. PDF extraction visits every page and uses OCR on pages with images, even when a heading provides a text layer. Native text is retained alongside OCR. OCR remains fallible: review handwriting, formulas, tables and illustrations against the original.

Manual imports and collected attachments share format detection based on file signatures, MIME types and download filenames. Supported formats: PDF; DOCX/PPTX/XLSX; ODT/ODP/ODS; PNG/JPEG/WebP/BMP; HTML/HTM/XHTML; TXT/Markdown/CSV/TSV/VTT/SRT/JSON/XML. Office extraction includes full document text, all slides in presentation order, speaker notes, all sheets/cells (including hidden sheets), embedded raster image OCR and related text parts. Spreadsheet values are stored/cached values, not a recalculated or visually formatted workbook. Legacy DOC/PPT/XLS, encrypted files, unsupported embedded objects and other image formats require a complete PDF or supported image export. Local HTML imports can read self-contained inline raster images; HTML with external attachments requires collection through Study or importing the complete files separately.

Limits fail explicitly: 50 MB per document, 500 PDF pages/slides/sheets, 100 OCR pages/images/regions, 150 MB expanded Office package, and two million extracted text characters. No tail is silently discarded. UTF-8, BOM-marked UTF-16 and Japanese Shift-JIS text exports are supported.

The ordinary AI assistant now previews and sends the full selected sources. If the question and full material exceed the configured source budget, sending is disabled with the required character count. Study uses the same no-truncation rule. Earlier collected document caches are re-extracted on the next collection/Study use, preserving existing notes in Library; saved audio transcripts are reused. Older manually imported notes cannot be rebuilt without the original files and should be re-imported when incomplete.

### Reference-page compatibility (0.6.3)

Inert `noscript` fallbacks in the HTML head no longer become document attachments when the browser parser moves their children into the body. This fixes course references with Google Tag Manager fallback frames while retaining every signed Study CDN image. The supported material hosts remain unchanged. Unsupported-source errors now identify the origin without exposing signed query parameters. Failed collections retry normally on Resume; completed audio is reused.
