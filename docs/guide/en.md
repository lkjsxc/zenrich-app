=== start | Getting started | What Zenrich does, how to install it, and how to sign in and run your first study session.

## What Zenrich is and is not

Zenrich is a free, open-source desktop app for macOS, Windows, and Linux made for students of ZEN University. It is independent of ZEN University and is not an official university product. Zenrich opens **ZEN Study** and **ZEN Portal** as tabs inside its own window alongside local tools for notes, transcripts, review cards, and AI chat.

Opening Zenrich alone never starts video playback, auto-study, course collection, or submissions. Zenrich never answers or submits reports or exams.

## Installing and first opening

Three desktop installers are available:

- macOS 14 or later with Apple silicon (`.dmg`)
- Windows x64 (`.exe`)
- Debian/Ubuntu amd64 (`.deb`)

Desktop packages include everything needed for local transcription and text extraction; you do not need to install separate tools. A new workspace opens empty, with no sample activity. The first opening may show a warning from macOS or Windows; see [FAQ](#faq). Zenrich does not check for updates by itself: see [Settings and data](#settings).

## Using the sidebar

From top to bottom, the sidebar on the left holds:

- **Search your library**: finds passages in your saved pages as you type.
- **University**: **ZEN Study** and **ZEN Portal**. A dot marks a site that is open.
- **Workspace**: **Today**, **Library**, **Review**, and **Archive**, plus **Study** and **Planner** once you switch them on.
- **More tools**: **Collect courses**, **AI assistant**, and **Transcripts**.
- **Customize tools**, **Guide** (this guide), and **Settings** at the bottom.

Choosing an item in the sidebar switches to its tab if it is already open anywhere; otherwise it replaces the Zenrich tool in front of its tile, or opens a new tab. Press the sidebar's collapse button to shrink it to an icon rail when you want more width. See [Tiles and tabs](#tiles) for arranging tabs side by side.

## Signing in to ZEN Study

1. Click **ZEN Study** in the sidebar to open it in a tab, then sign in with your university account. **ZEN Portal** starts at the university's sign-in entry.
2. Sign in once. Your sign-in is kept in Zenrich's own browser profile on this computer and shared across all tabs.
3. Once a **ZEN Study** tab is open and signed in, Zenrich reads your course list every day and your report deadlines every 6 hours while the app is open. Open deadlines appear under **Deadlines** in **Today**.

## Running your first auto-study

Open a chapter's material list in a **ZEN Study** tab and press **Auto-study** in the toolbar above the page. One click starts from the first unfinished material and runs to the end of the course. See [Auto-study](#study) for pausing, quizzes, and transcripts.

## Setting up AI

New desktop profiles default to local AI on this computer (NVIDIA Nemotron 3.5 Bolt E4B). Open **Settings** → **AI and transcription** and press **Download (5.1 GB)** for the one-time download, or press the same button shown in **AI assistant** before your first question. You can switch to an online AI service at any time. See [AI and transcription](#ai).

## Where your data lives and limits

Notes, tasks, review cards, imported audio, and collected course text are stored locally on this computer. Collected course files and extracted audio are saved under `~/.zenrich/archives` (Windows: `%USERPROFILE%\.zenrich\archives`), and files downloaded from university pages go to `Downloads/Zenrich`.

Zenrich does not sync data or keys between devices. Clearing app data or changing profiles can remove local work, so press **Export workspace** in **Settings** regularly; see [Settings and data](#settings).

=== tiles | Tiles and tabs | How to split the window into tiles, move and resize tabs, and use university pages beside tools.

## Splitting a tile

Every view in Zenrich is a tab, including **Today**, **Library**, **AI assistant**, **Settings**, and each **ZEN Study** or **ZEN Portal** page. Each tile has its own row of tabs.

Grab a tab and drop it on the left, right, top, or bottom edge of a tile to split that tile. A new tile opens on that side with the tab inside it. While you drag, the area where the tab will land is shaded.

## Moving, reordering, and closing tabs

- Drag a tab along its row to reorder it.
- Drag a tab onto the middle of another tile to move it into that tile.
- Middle-click a tab, press its **×**, or press `Ctrl+W` (`Command+W` on macOS) to close it. Closing the last tab in a tile leaves a New tab page.

## Resizing, folding, and maximising tiles

Drag the line between two tiles to resize them. When the divider line has focus, press the arrow keys to move it.

Open a tile's **…** menu for tile actions:

- **New tab**
- **New tile on the right** and **New tile below**
- **Move this tab to a new tile**
- **Maximize tile** / **Restore tile** (`Esc` also restores a maximised tile)
- **Fold tile** / **Unfold tile** (folding shrinks the tile to a narrow strip)
- **Close tile**, or **Close tile and its page**

Your tiles and Zenrich tools are kept when Zenrich restarts. University pages do not reopen by themselves: open a New tab page and press **Reopen** under **Last session**.

## The New tab page

Click **+** after the last tab, double-click the empty space after the tabs, or press `Ctrl+T` (`Command+T` on macOS) to open a New tab page. It lists **ZEN Study**, **ZEN Portal**, saved chapters, near deadlines, the pages that were open last time, and the Zenrich tools you have on. **Settings** and **Customize tools** are only in the sidebar.

## Arrangements and where new tabs open

In **Settings** → **Tiles and tabs**, **Arrange the open tabs** lays out your open tabs in one step:

- **One tile**: puts every tab together in one row, as in a browser.
- **Page beside tools**: places university pages on the left and Zenrich tools on the right.
- **Study day**: arranges a university page, **Library**, and **AI assistant**.

In the same section, choose where new tabs open: **Pages with pages** (the default: university pages open in the tile showing a page, and tools open in the tile showing a tool) or **In the tile I'm using**.

Choosing a place in the sidebar shows its tab if it is open anywhere; otherwise it replaces the Zenrich tool in front of its tile, or opens as a new tab.

## University pages and helpers beside a page

Opening **ZEN Study** or **ZEN Portal** from the sidebar shows the tab you already have so you keep your place; saved chapters open in a new tab. Page addresses are shown without sign-in details. Links to other websites open in your system browser. If such an address contains `?` or `#`, Zenrich shows **Link not opened** instead; open that page from your usual browser. Links that a page opens in a new window open as a new tab, except sign-in pop-ups, which open as small separate windows. Up to 12 university pages can be open at once. The arrow button at the right of the toolbar opens the page in your system browser.

Downloads from university pages are saved to `Downloads/Zenrich`. When a page saves a PDF, Office document, image, or text file, press **Import into Library** in the notice above the page to extract and save its text. Camera and microphone settings work on ZEN pages; macOS asks once for permission.

The toolbar above a university page opens one helper at a time beside the page:

- **Study**: controls and progress for [Auto-study](#study).
- **Save**: saves a selected passage or a bookmark to **Library**, with a video's playback position and an optional deadline task.
- **Transcript**: controls for saving transcripts while you study.

The speaker button and slider above a page set the volume of that tab: everything its pages play, not only videos. Each tab has its own level, and the button mutes only that tab. A muted tab shows a crossed-out speaker beside its title. A new tab starts at the level you chose last, also after a restart; a mute is not kept.

A player's own volume control still works. What you hear is the player's volume scaled by the tab's, so a player at 50% in a tab at 50% plays at 25%. Zenrich does not change the sound of sign-in pages, and a sentence a page is already reading aloud finishes at its old volume.

## Narrow window limit

In a window narrower than 801 pixels, one tile shows every tab. Your arrangement comes back when the window is wider. Use the sidebar's collapse button to turn the sidebar into an icon rail if you need more horizontal space.

=== study | Auto-study | How to run auto-study through a course, handle confirmation quizzes and transcripts, and recover when a run pauses.

## Starting, pausing, resuming, and choosing scope

1. Open a chapter's material list in a **ZEN Study** tab.
2. Press **Auto-study** in the toolbar above the page. One click starts from the first unfinished material and runs to the end of the course.
3. The **Study** helper opens beside the page and shows the run with **Pause** and **Stop**.

To begin somewhere else, or to stop at the end of the chapter, open **Choose where it starts and stops** in the **Study** helper before you start. When a run is already saved, the same choice is under **Start over from another material**; press **Start new run** there. Only one run works at a time.

Videos play through the official player at normal speed, waiting for the official watched indicator. Completed materials are skipped, chapter order follows the course page, and a run handles up to 1,000 materials.

While a run is active, the toolbar button reads **Pause**. When a course has a saved run, the button reads **Resume auto-study**. **Resume** continues in place if the material you left off at is still open. From another chapter or the course page, it opens that material directly (closing a different open material first). A quiz whose answer was already sent is always checked against **ZEN Study**'s own result.

## Answering confirmation quizzes

**Answer quizzes with AI** is on by default in the **Study** helper. When a run reaches a short confirmation quiz, Zenrich reads the preceding lecture and its attached materials (transcribing the lecture on this computer if **Library** does not have it yet) and sends the question with that text to the AI. If the lecture is too long to send whole, Zenrich sends the passages most related to the question.

Only AI on this computer or a free connection answers quizzes: OpenRouter with a free model, or the **Free fallback connection**. With any other service, or before the local AI is downloaded, Zenrich picks a choice without reading the lecture and lists it under **Answers to check**; a written question pauses the run.

Zenrich fills in the answer on the page and checks it with the page's own answer button. When resuming on a quiz that already shows the run's own saved choice, Zenrich checks that choice once without calling AI again; any other saved choice is left for you.

Formulas typeset as TeX are read from the page. If your AI supports pictures (on this computer this requires **Add picture reading (560 MB)** in **Settings** → **AI and transcription**), only the pictures inside the quiz itself are sent, never your screen. If your AI cannot read pictures, it is told it cannot see the figure and answers from the rest of the text.

## Answers to check and wrong answers

An unsure answer does not stop the run: if the AI is unsure, its best answer is used, including for written or checkbox questions. If no usable answer arrives (AI not set up, an error, a timeout, an unreadable reply, or every free connection cooling down), Zenrich picks the choice whose wording best matches the lecture text. For a written question there is nothing to pick from, so the run pauses (or waits for a free connection).

Every unsure answer, text-matched fallback answer, answer made without picture reading, and answer from local picture reading is listed under **Answers to check** in the **Study** helper.

If **ZEN Study** marks a single-choice answer wrong, Zenrich reopens the quiz with Study's own control and tries a different choice, up to 5 times, never submitting the same wrong choice twice. If a quiz is still not passed, Study does not offer it again, or a written or checkbox answer is wrong, it is marked **not passed** in the **Study** helper. Zenrich does not submit it again and moves on if Study allows; redo that quiz yourself.

## Saving transcripts as you go

**Save transcripts as you go** is on by default in the **Transcript** helper. While a video plays, Zenrich downloads that lecture in the background, transcribes it on this computer, and reads its attached materials so the text is usually ready before the quiz. If it is not finished in time, the quiz waits for it.

After each finished video, Zenrich checks the course again and transcribes any finished lectures not yet in **Library** (including ones finished earlier) using the bundled local speech model, saving them to **Library** and **Archive**. Only one background pass runs at a time, and the playing lecture goes first. Starting or resuming a run pauses the background pass with finished work saved. The first transcript downloads about 1 GB of speech models. With this option off, a lecture is transcribed only when a quiz needs it.

## When auto-study stops and what it never does

If a video fails to start or stalls, Zenrich retries automatically (waiting, retrying start, pausing and playing, nudging playback by a tenth of a second, and reloading the page once) before pausing with a message. System pauses from another app's sound or an audio device change are undone after a few seconds.

The run waits about 3 seconds before each step on the page and gives a question at least 5 seconds before answering.

If **ZEN Study** does not show the next page, the run opens the chapter again by itself and goes on where it was. It keeps trying, at most 5 minutes apart, and the **Study** helper shows what it is waiting for. If a sign-in page appears, sign in and open the course again. An answer that was already sent is never sent twice.

The run pauses when:

- You press **Pause**, click or press a key on the page to pause the video, close the tab, reload manually, leave the course, or restart Zenrich.
- **Answer quizzes with AI** is off and a quiz is reached.
- A quiz has a written question with no AI answer, a formula shown only as a drawing, choices that are only pictures without names, or audio or video.
- **ZEN Study** needs something from you, such as identity verification or a condition for the next chapter, or does not mark a video as watched.

Whenever a run stops, the **Study** helper explains in Japanese what happened and what to press. After answering a quiz yourself, press **Resume saved run**. Keep the **ZEN Study** tab open and visible while running: closing the **Study** panel does not stop it, but a hidden tab may pause playback. Keyboard media keys and headphone buttons cannot be told from a system pause, so use **Pause** in Zenrich instead.

Auto-study never answers or submits reports or exams.

=== transcripts | Transcripts and course collection | How to collect completed courses, transcribe recordings, import documents, assemble report prompts, and export courses.

## Collecting completed courses

1. Open **ZEN Study** in a Zenrich tab, sign in, and keep that tab open.
2. Open **More tools** → **Collect courses**. Choose a saved course or paste its Study course link, then press **Find completed materials**.
3. Review the list and exclude any sources you do not want.
4. Press **Start collection** and keep Zenrich open. You can work in other tabs while video download, local audio extraction, local Qwen3-ASR transcription, document extraction, and report-instruction collection run one by one.

Opening Zenrich never starts collection on its own. Stopping cancels current and later items while keeping completed text saved. After a restart, press **Resume** to reuse completed materials and local audio. Re-discovering a course updates the existing collection. A refused request, expired login, rate limit, full disk, or disconnected helper pauses collection until you retry.

Collected files and extracted audio are stored under `~/.zenrich/archives` (Windows: `%USERPROFILE%\.zenrich\archives`). Downloaded video is deleted after verified audio extraction unless **Keep downloaded video** is selected. The first transcription downloads about 940 MB of speech weights, and the first image or scanned page needing OCR downloads NDLOCR-Lite separately. Allow at least 1.5 GB of free space plus room for course files.

## Preparing a report prompt

Open **Report prompt** and choose a report. Zenrich combines all selected saved text in course order with source IDs, timestamps or page numbers, and missing-source warnings. Choose **Copy prompt**, **Save Markdown**, or **Save split files**. No AI service is called to assemble the prompt, and no report is generated or submitted.

## Transcribing recordings and importing documents

In **Transcripts**, press **Import audio**, label its course, and press **Transcribe audio**. It runs on this computer, with no key. A recording can be up to 50 MB and one hour. Keep **Transcripts** in front while it works: switching that tile to another tab stops it. Finished parts are kept; press **Continue transcription** to go on. Advanced settings keep the option to use a compatible remote speech service for imported recordings; remote services may charge and are never used automatically for course collection.

Press **Import document or image** to extract text from PDFs, Office files, or images with Japanese and English OCR. Course collection uses NDLOCR-Lite first with Tesseract fallback; manual imports use bundled Tesseract. Saved results can be edited in **Library**.

## Archive and Export courses

Open **Archive** to browse collected course materials, or to find and restore archived notes, tasks, and review cards.

Choose **Export courses** to save one `.zip` file where you pick, with a folder for each chosen course containing:

- Transcripts, material texts, **Library** pages, review cards, and deadlines as Markdown
- Confirmation tests with the answers sent and their results (recorded from version 0.6.40 on)
- The same data as `data.json`
- Original collected files

Lecture audio and videos are excluded until you switch them on. Nothing is uploaded.

## Supported formats and limits

Supported formats for collection and manual import:

- Documents: PDF, DOCX, PPTX, XLSX, ODT, ODP, ODS
- Images: PNG, JPEG, WebP, BMP, GIF, SVG
- Text and subtitles: HTML, HTM, XHTML, TXT, Markdown, CSV, TSV, VTT, SRT, JSON, XML (UTF-8, UTF-16, and Japanese Shift-JIS)

Office extraction reads full text, all slides in order, speaker notes, all sheets and cells (including hidden sheets, using stored values rather than recalculating), and OCR on embedded images. PDF extraction reads every page, keeping native text alongside OCR on pages with images. Long images are OCRed in overlapping regions with coordinates; animated GIFs are read from the first frame; SVGs keep written text and OCR their drawings without running scripts or loading external links.

Limits fail explicitly rather than cutting off text silently:

- 50 MB per document or manual audio import (streamed lecture videos do not have this limit)
- 500 PDF pages, slides, or sheets
- 100 OCR pages, images, or regions
- 150 MB expanded Office package
- 2,000,000 extracted characters

Legacy DOC, PPT, and XLS files, encrypted files, external hosts, and JavaScript-only viewers are not supported; export them as PDF or a supported image first. OCR is fallible: review handwriting, tables, formulas, illustrations, and names against the original.

=== library | Library and Today | How to save notes from pages, search, pin, summarise, export, and track deadlines in Today.

## Saving notes from a university page

While reading a **ZEN Study** or **ZEN Portal** page in a Zenrich tab, press **Save to Library** in the toolbar (or open the **Save** helper) to save a selected passage or a bookmark of the page as a **Library** note. The note includes a source link, a video's playback position if you are watching a lecture, and an optional deadline task. Sign-in pages are never saved.

When a university page downloads a PDF, Office document, image, or text file to `Downloads/Zenrich`, press **Import into Library** in the notice above the page to extract and save its text.

## Working with Library notes

**Library** holds your saved passages, bookmarks, lecture transcripts, and imported documents. Saved results from imports and pages can be edited directly in **Library**.

- **New page**: write a note of your own. Edits are saved as you type.
- **Import document or image**: add a text, PDF, subtitle, Office, or image file here, in **Transcripts**, or from a page's download notice. Scanned PDF pages and PNG, JPEG, WebP, BMP, GIF, and SVG images run on-device Japanese and English OCR. See [Transcripts and course collection](#transcripts) for formats and limits.
- **Search**: type words from a title, course, or text in the search field above the list or in the sidebar; see **Searching your pages** below.
- **Pin note**: keeps a page at the top of the list. To have **AI assistant** read a page with every message, use **Pin pages** in the assistant's **Options**; see [AI assistant](#assistant).
- **Summarize**: each **Library** page has a **Summarize** button with **Short**, **Medium**, or **Detailed** length, in the language of the page (**Same as the sources**), **Japanese**, or **English**. You can switch to another tab while a summary runs and return when it finishes.
- **Make cards**: turn the page into review cards; see [Review](#review).
- **Export Markdown**: save the page as a `.md` file.
- **Archive page** and **Delete page**: an archived page can be restored in **Archive**; a deleted page cannot.

## Searching your pages

The results are the passages themselves, grouped by page, with the matching words marked. A transcript passage shows its time in the lecture and a document passage its page number. Click a passage to open its page at that place, shaded until you edit the page. **Back to results** returns to the list where you left it.

**Search by meaning** also finds passages that say the same thing in other words or in another language: a search for 録音の同意 can find an English slide about informed consent. They are listed under **In other words**. To set it up, press **Turn on search by meaning** under the results of a search, or **Turn on** in **Settings** → **AI and transcription** → **Search by meaning**. The first time, it downloads a small extra model (639 MB), which then reads all your pages on this computer, and new pages as you add them. While it is still reading, only the pages read so far are searched by meaning. Words are always found on every page.

**AI assistant** uses search by meaning too when it looks something up in your lectures. If results look wrong, press **Read all pages again** in the same section.

## Today and Deadlines

**Today** lists your next five university deadlines and tasks under **Deadlines** (**Next up** when **Planner** is on), cards ready to review, and recent pages. With **Study autopilot** on in **Customize tools**, it also shows your saved course position.

Once a **ZEN Study** tab is open and signed in (or after an earlier read has succeeded), Zenrich refreshes report deadlines every 6 hours and your course list every day while the app is open. If **ZEN Study** cannot be reached or your session expires, existing deadlines and tasks stay visible. Sign in again, then press **Refresh Study deadlines** in **Planner** or **Refresh courses** in **Collect courses**. Refreshing courses or deadlines never starts playback, collection, or submissions.

If you want to manage your own tasks beside university deadlines with course labels, a manual refresh button, and `.ics` calendar export, turn on **Study planner** in **Customize tools** at the bottom of the sidebar; see [Settings and data](#settings).

## Limits

- Older manually imported notes cannot be re-extracted automatically without their original files. If an older note is incomplete, import the original file again.
- OCR text from scanned PDFs and images can misread handwriting, tables, formulas, illustrations, and names; check important details against the original.
- **Library** data is stored locally on this computer and is not synced between devices. Press **Export workspace** in **Settings** regularly.

=== assistant | AI assistant | How to chat with AI assistant, cite lectures, attach files, steer answers, and check what is sent.

## Chatting and asking about a lecture

**AI assistant** answers general questions, study advice, and course questions, and remembers earlier turns in the same session. Your messages appear on the right, the newest at the bottom, with the message box underneath.

Press `Ctrl+Enter` (`Cmd+Enter` on macOS) to send a message, and `Enter` to start a new line.

When you ask about a course, the assistant opens your lectures itself without requiring you to pick sources first. It knows which lecture is open in a **ZEN Study** tab and reads any pages you pinned. Both local AI on this computer and an online AI service can look up and cite your lectures. You can watch each lookup as it runs and the answer as it is written.

When the model thinks before it answers and its service passes that text on, a **Thinking** line above the answer shows the sentence it is on. Click the line to open the full text in place and follow it. Afterwards the line says how long the model thought. Some models and services send no thinking, and then no line appears.

Thinking first takes extra time. To get answers sooner, open **Options** and choose **Answer without thinking first**; **Think before answering** turns it back on. The choice is not offered for a service that Zenrich cannot ask to think.

Under a finished answer, **Copy** copies it and **Save as a page** keeps it in **Library** with its sources.

## Citations

Citations point to exact lines in a source, such as `S1 L12–L18`. A checked citation confirms those lines were read for that answer. Click any citation to open the source page beside the chat with those lines highlighted, even if the page was edited later.

An answer without citations comes from the model's general knowledge rather than your lectures; check facts that matter.

## Adding files to a message

Press **Add files** (the paperclip icon), drag and drop files, or paste to attach up to 6 documents, pictures with text, or subtitle files to a message. Their text is extracted on this computer, only the text is sent to your chosen AI, and the files stay with that conversation without being saved to **Library**. If only part of a long file was read, a line under the answer says so.

## Steering, queuing, stopping, and switching tabs

While the assistant is answering:

- Press `Ctrl+Enter` (`Cmd+Enter` on macOS) to steer the current answer.
- Press `Alt+Enter` (`Option+Enter` on macOS) to queue a follow-up message.
- Press `Esc` to stop immediately.

The AI works on one request at a time. If something else is ahead, such as a quiz in auto-study or a summary, your question waits and shows its place, for example **Queued, 1 ahead: a Study quiz**. The answer follows by itself. **Stop** takes the question out of the queue. Summaries and **Make cards** wait in the same way, with **Cancel**.

If a message fails or is stopped, it returns to the message box along with its attached files. You can switch to another tab while the assistant is working: the answer continues in the background, and both the finished reply and any unsent draft are there when you come back.

## New session and Options

Press **New session** to clear the chat and start over. Open **Options** beside it for:

- **Pin pages**: choose up to six **Library** pages. The beginning of the first four is read with every message.
- **Compact the conversation**: keep only the recent part of a long conversation.
- **What is sent**: inspect the destination, instruction, read-only tools, and pages in scope before sending.
- **Summarize pages**: condense sources you choose. You can also use the **Summarize** button on a **Library** page .

## Limits and problems

- Conversations are kept in memory only until you close Zenrich and are not saved to disk. Use **Save as a page** for an answer you want to keep.
- In chat, the assistant reads only the parts of your pages it needs. If the conversation grows too long, a message says so: use **Compact the conversation** or **New session**.
- **Summarize pages** sends the chosen pages in full. Its button is disabled when they are too long; choose fewer pages.
- **AI assistant** does not retry failed requests automatically.

=== ai | AI and transcription | How to run AI on this computer or with an online service, set up picture reading and speech models, and manage API keys.

## Where each feature runs

Open **Settings** → **AI and transcription**. At the top, **Where each feature runs** lists one line per feature:

- AI assistant and summaries
- Study quiz answers
- Making cards
- Lecture transcripts

Each line shows whether that feature runs on **This computer** or an online service, what it sends online, and what still needs to be set up.

Selecting **This computer** keeps source text on your device, uses no API key, and disables automatic fallback to the cloud. **Make cards from pages** follows the same choice: when set to **This computer**, it sends pages to an online service only if you explicitly pick that service on **Make cards**, and only for that visit. Course collection and auto-study always transcribe on this computer; a remote speech connection applies only to manually imported recordings.

## Setting up AI on this computer

New desktop profiles default to the local NVIDIA Nemotron 3.5 Bolt E4B model for **AI assistant**, summaries, supported **Study** tasks, and card making.

1. Open **Settings** → **AI and transcription**.
2. Under **Model on this computer**, press **Download** beside a model. The standard one is 5.1 GB; **AI assistant** offers the same download before your first question. Answers take longer than online services, especially without a graphics card.
3. To let local AI read figures in **ZEN Study** quizzes, install the optional **Add picture reading (560 MB)** in the same section. Answers about pictures from local picture reading are always listed under **Answers to check**.
4. To download the local speech model ahead of your first transcript, press **Download now (940 MB)** under **Lecture transcription** in the same section.

### Choosing another model

**Model on this computer** lists every model with its download size and the memory a computer needs for it. If your computer has too little memory or disk space, the list says so.

| Model                             | Download | Computer memory | About                                                                      |
| --------------------------------- | -------- | --------------- | -------------------------------------------------------------------------- |
| NVIDIA Nemotron 3.5 Bolt          | 5.1 GB   | 16 GB or more   | The standard model. The only one that can look at quiz pictures.           |
| Qwen3.5 4B                        | 2.7 GB   | 16 GB or more   | The smallest.                                                              |
| Qwen4 35B A3B, compact            | 24.5 GB  | 32 GB or more   | Far larger, compressed hard; loses some accuracy.                          |
| Qwen4 35B A3B, Japanese technical | 37.5 GB  | 48 GB or more   | The same large model, tuned by satoyon2026 for Japanese technical writing. |
| Qwen4 35B A3B                     | 35.2 GB  | 48 GB or more   | Lighter compression, closer to the original.                               |

A new download is used as soon as it is ready. To switch between downloaded models, select one; it answers from the next request on. **Delete** frees the disk space.

## Setting up an online AI service

In **Settings** → **AI and transcription**, choose **Online service**. The easiest start is OpenRouter: make a key at `openrouter.ai/keys`, paste it under **API key**, and press **Save connection**. A free model is already chosen. Zenrich keeps using this computer until you save.

For another provider, open **Advanced** and set the **API format**, **Model ID**, and **API endpoint**. The formats are:

- OpenAI-compatible chat
- OpenAI Responses
- Google Gemini
- Anthropic Messages

Ollama and LM Studio can be used through their compatible local endpoints. Not every vendor or model supports the same parameters.

Press **Save connection** to store the settings and key in this profile, or **Use for this session only** to keep a newly entered key in memory only until Zenrich closes. **Test connection** asks one sample question and sends no university data. Speech-transcription settings and keys for imported recordings are saved separately.

## What is sent online

When a feature runs on **This computer**, no text or images are sent to an external AI service.

When you use an online service, source text is sent only to the endpoint you configured, and only after you send a message or action or while an explicitly started auto-study run is active. For quizzes with figures, only the pictures shown in the quiz itself are sent (never your screen), and if a free online model does not accept pictures, Zenrich asks again without them. Under **Advanced** you can limit how much text is sent (**Source budget**) and how long a reply may be (**Maximum response tokens**). Neither limits what the provider charges, and its own data policy applies.

## Keys and limits

- Saved keys are never redisplayed; leave the replacement field blank to keep an existing key. Changing the endpoint URL requires a matching key.
- Keys are stored in this profile without an extra password and are not stored in an OS keychain: anyone with access to your profile on this computer can use a saved key.
- Keys are excluded from backups and exports, never synced between devices, and never forwarded to university pages.
- Press **Delete key** to clear both the saved and in-memory key and stop related Study activity. Restoring a saved key never sends a request, starts auto-study, or starts transcription.

=== review | Review | How to study flashcards with spaced repetition, generate cards from Library pages, and import or export decks.

## Studying cards in a review session

**Review** stores question-and-answer cards in decks and schedules them using FSRS spaced repetition.

1. Open **Review** and start a session in a deck.
2. Press `Space` or `Enter` to reveal the answer.
3. Press `1` (**Again**), `2` (**Hard**), `3` (**Good**), or `4` (**Easy**) to grade your recall. Each grade shows when the card will return.
4. Press `Ctrl+Z` (`Command+Z` on macOS) if you want to take back the last grade.

You can change how much you aim to remember in **Settings**; see [Settings and data](#settings).

## Writing and arranging cards

Press **New card** to write a card yourself. **New deck** is in the menu beside **Make cards**. Open a deck to edit, move, archive, or delete its cards; **Start over as new** in a card's menu resets its schedule.

## Making cards from Library pages

Choose **Make cards from pages** to generate suggested question-and-answer cards with citations from your **Library** pages.

- It runs where **Settings** says AI runs (**This computer** or your online service). Even when **Settings** is set to **This computer**, you can choose your online service directly on **Make cards** for that visit only.
- Generation continues in the background if you switch to another tab, and the suggested cards are ready when you come back.
- Nothing is added to your decks until you choose to keep each card.

## Importing, exporting, and restoring cards

- **Import**: import cards from CSV or Anki text files.
- **Export**: **Export this deck (CSV)** saves one deck, **Export all cards (CSV)** saves everything.
- **Course exports and backups**: review cards are included in **Export courses** (as Markdown and `data.json`) and in full app backups (with their decks, citations, and schedules).
- **Restore**: archived review cards can be found and restored in **Archive**.

## Limits

- Cards suggested by **Make cards from pages** are generated by AI; check them against their citations before keeping them.
- Re-importing a full backup creates duplicate copies of existing review cards.
- Review decks stay on this computer and do not sync between devices.

=== settings | Settings and data | Overview of each Settings section, Planner, backups, imports, key deletion, and app updates.

## Settings sections

- **AI and transcription**: see **Where each feature runs**, download local AI and the speech model, or set up an online service and its key. See [AI and transcription](#ai).
- **Appearance**: **Match system**, **Light**, or **Dark**.
- **Tab volume**: one slider for every open university tab and the tabs you open later. A tab you muted stays muted. To change a single tab, use the speaker and slider above its page. See [Tiles and tabs](#tiles).
- **Tiles and tabs**: **Arrange the open tabs** and **Where new tabs open**. See [Tiles and tabs](#tiles).
- **Review**: how much you want to still remember when a card comes back: 80%, 85%, 90% (default), or 95%. Higher means more reviews each day.
- **Your data on this device**: backups, importing, and erasing.

## Choosing which tools appear

Open **Customize tools** at the bottom of the sidebar and switch each tool on or off. Hiding a tool keeps its data. Two names differ from the sidebar: **Study partner** is **AI assistant**, and **Transcripts & materials** is **Transcripts**. Turning off **Personal library** turns off both.

**Study planner** and **Study autopilot** are off at first. **Study planner** adds **Planner** to the sidebar: your own tasks beside university deadlines, course labels, a manual refresh of deadlines, and **Export calendar** for an `.ics` file. While it is off, open tasks and deadlines are still listed under **Deadlines** in **Today**. **Study autopilot** adds the **Study** page, with your saved positions, quizzes to redo, and reports you still have to submit yourself. **Auto-study** above a **ZEN Study** page works either way.

## Backups and importing data

Press **Export workspace** regularly and keep a copy somewhere safe. A backup includes:

- Notes, tasks, and archive state
- Review cards with their decks, citations, and schedules
- Imported audio with its transcript link
- Collected course text

Backups exclude API keys, provider settings, speech credentials, and original downloaded course files (which remain on this computer under `~/.zenrich/archives` or `%USERPROFILE%\.zenrich\archives`).

Press **Import backup or capture** to bring one in. A backup can be up to 200 MB; if imported audio makes it larger, the export fails. Delete recordings you no longer need, or use **Export courses** in **Archive**.

Zenrich checks the file first, then adds copies in one step without overwriting existing work. Study deadlines already here are kept; importing the same backup twice duplicates everything else.

## Erasing data and limits

- Backups are **not encrypted**. Store them with the same care as other private university files.
- **Erase data…** deletes notes, tasks, cards, audio, course text, and Study positions after you type `erase`. Your AI connection and saved key are kept. Export a backup first, and stop auto-study and collection.
- **Erase data…** leaves files on the disk: `~/.zenrich/archives`, `Downloads/Zenrich`, and the AI model in `~/.zenrich/local-ai`. To free that space, close Zenrich and delete those folders yourself.
- **Delete key** in **AI and transcription** erases a stored API key and stops related Study activity.

- Clearing app data or changing profiles can remove local work. There is no sync between devices.

## Updating Zenrich

Zenrich does not check for updates by itself. Your version is at the bottom of each Zenrich page. Download a newer installer from `github.com/lkjsxc/zenrich-app/releases` and install it over the old one; your data stays. Installers are published for macOS 14 or later on Apple silicon (`.dmg`), Windows x64 (`.exe`), and Debian/Ubuntu amd64 (`.deb`).

=== keys | Keyboard and mouse | Complete reference of keyboard shortcuts and mouse actions in Zenrich, grouped by place.

## Tabs and tiles (keyboard)

On macOS, use `Command` where `Ctrl` is written, except for `Ctrl+Tab` and `Ctrl+Shift+Tab`, which are the same. The first four shortcuts also work while a university page has focus.

| Key                          | Action                                                           |
| ---------------------------- | ---------------------------------------------------------------- |
| `Ctrl+T`                     | Open a New tab page                                              |
| `Ctrl+W`                     | Close the current tab                                            |
| `Ctrl+Tab`                   | Switch to the next tab                                           |
| `Ctrl+Shift+Tab`             | Switch to the previous tab                                       |
| `Left arrow` / `Right arrow` | Move to the neighbouring tab (when a tab is focused)             |
| `Home`                       | Move to the first tab (when a tab is focused)                    |
| `End`                        | Move to the last tab (when a tab is focused)                     |
| `Delete`                     | Close the focused tab                                            |
| `Arrow keys`                 | Resize two tiles (when the divider line between them is focused) |
| `Esc`                        | Restore a maximised tile (not while a university page has focus) |

## Tabs and tiles (mouse)

| Action                                                                   | Result                                                                                                                                                                                              |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drag a tab along its row                                                 | Reorder the tab                                                                                                                                                                                     |
| Drag a tab onto the middle of another tile                               | Move the tab to that tile                                                                                                                                                                           |
| Drag a tab to the left, right, top, or bottom edge of a tile             | Split the tile and open a new tile on that side with the tab                                                                                                                                        |
| Drag the line between two tiles                                          | Resize the tiles                                                                                                                                                                                    |
| Click **+** after the last tab, or double-click the empty space after it | Open a New tab page                                                                                                                                                                                 |
| Middle-click a tab, or click its **×**                                   | Close the tab                                                                                                                                                                                       |
| Click **…** on a tile                                                    | Open the tile menu (**New tab**, **New tile on the right**, **New tile below**, **Move this tab to a new tile**, **Maximize tile** / **Restore tile**, **Fold tile** / **Unfold tile**, close tile) |

## University pages

These shortcuts also work while a **ZEN Study** or **ZEN Portal** page has focus.

| Key                                | Action                            |
| ---------------------------------- | --------------------------------- |
| `Alt+Left` (`Command+[` on macOS)  | Go back in the university page    |
| `Alt+Right` (`Command+]` on macOS) | Go forward in the university page |
| `Ctrl+R` or `F5`                   | Reload the university page        |

## AI assistant

| Key or action                               | Result                                                           |
| ------------------------------------------- | ---------------------------------------------------------------- |
| `Ctrl+Enter` (`Cmd+Enter` on macOS)         | Send message; while answering, steer the answer                  |
| `Enter`                                     | Start a new line                                                 |
| `Alt+Enter` (`Option+Enter` on macOS)       | Queue a follow-up message while answering                        |
| `Esc`                                       | Stop the current answer immediately                              |
| Click a citation (for example `S1 L12–L18`) | Open the cited page beside the chat with those lines highlighted |
| Click **Add files**, drop, or paste         | Attach up to 6 documents, pictures with text, or subtitle files  |

## Review session

| Key                | Action                   |
| ------------------ | ------------------------ |
| `Space` or `Enter` | Reveal the answer        |
| `1`, `2`, `3`, `4` | Grade the card           |
| `Ctrl+Z`           | Take back the last grade |

## Limits

- Manually reloading a **ZEN Study** page with `Ctrl+R` or `F5` pauses an active auto-study run.
- Keyboard media keys and headphone buttons cannot be told from a system pause during auto-study; press **Pause** in Zenrich instead.

=== faq | FAQ and troubleshooting | Short answers to common questions and problems in Zenrich.

### Is Zenrich an official ZEN University app?

No. Zenrich is a free, open-source desktop app independent of ZEN University.

### Does Zenrich submit reports or exams?

No. Auto-study never answers or submits reports or exams. **Report prompt** only combines your saved course text without calling AI or submitting anything.

### Why did my computer warn me when opening the installer?

Zenrich is not registered with Apple or Microsoft, so they warn about it. Download it only from `github.com/lkjsxc/zenrich-app/releases`.

- macOS: try to open it once, then choose **Open Anyway** under System Settings, Privacy & Security.
- Windows: choose **More info**, then **Run anyway**.

### Why did auto-study pause?

A run pauses if you press **Pause** or pause the video on the page, close or reload the tab, leave the course, restart Zenrich, or reach a quiz that needs you (when **Answer quizzes with AI** is off, or on a written question with no AI answer, a formula shown only as a drawing, or a question with audio or video). Check the message in the **Study** helper, complete the step if needed, and press **Resume saved run**.

### Why did my headphone button or keyboard media key not pause auto-study?

Media keys and headphone buttons cannot be told from a system pause, so Zenrich resumes playback after a few seconds. Press **Pause** in Zenrich to stop a run.

### Why is a quiz listed under Answers to check or marked not passed?

**Answers to check** lists quiz answers where the AI was unsure, fell back to wording match, could not see a figure, or used local picture reading. **Not passed** means a single-choice quiz did not pass after up to 5 different attempts (or Study did not offer a retry), or a written or checkbox answer was wrong. Redo those quizzes yourself.

### Where is Planner?

**Planner** is off by default. Turn on **Study planner** in **Customize tools**, at the bottom of the sidebar. Even while it is off, open tasks and deadlines appear under **Deadlines** in **Today**.

### Why did my AI assistant chat disappear after I closed Zenrich?

Conversations in **AI assistant** stay in memory only until you close Zenrich and are not saved to disk. Press **Save as a page** under an answer to keep it in **Library**.

### Why is sending disabled in AI assistant?

Set up AI in **Settings** first, wait until added files have been read, and remove any file that could not be read.

### Does Zenrich send my login or API keys to third parties?

No. Your **ZEN Study** sign-in cookie goes only to **ZEN Study**, never to external services. API keys stay on this computer, are excluded from backups and exports, and are never sent to university pages.

### Why did a document or image fail to import?

Imports fail explicitly when a file exceeds 50 MB, 500 PDF pages/slides/sheets, 100 OCR pages/images/regions, 150 MB expanded Office size, or 2,000,000 characters, or when it is encrypted or a legacy DOC, PPT, or XLS file. Export unsupported files as PDF or PNG/JPEG first.

### Does Zenrich sync between computers?

No. Data and keys stay on this computer. Press **Export workspace** in **Settings** to safeguard or move your work; backups are not encrypted and exclude API keys.
