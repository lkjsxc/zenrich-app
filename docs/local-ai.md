# Local AI engine

New desktop profiles select a keyless local connection. Existing settings and web profiles are preserved. Students set it up in **Settings → AI and transcription**: choose **This computer** and **Download (5.1 GB)**. The progress, Cancel and errors also appear in the AI assistant, which offers the same Download before the first question, and in Study's connection card. **Online service** keeps the key-based editor; switching back and forth keeps saved keys. The UI reads the engine through `src/ai/useLocalAi.ts`, one shared state over the workspace API in `src/ai/local.ts`, so a download keeps going while the student moves between screens. The page opens with **Where each feature runs** (`src/ui/AiRoutes.tsx`): `featureRoutes` in `src/ai/routes.ts` reads the same settings and choices the features use (`settings.provider`, `studyProfiles`, `cardChoice` and `cardProfile`, `settings.speech`) and only reports them, so a new route belongs in that function too.

1. Install the Zenrich desktop app. Its bundled helper runs the engine; no separate setup is needed.
2. Check `localStatus()`. Show the download size, source and license before requesting setup. Call `prepareLocal(signal, onProgress)` once on explicit consent. The assistant chat stops waiting after 10 minutes without new output from the local model (2 for online services) and shows the elapsed time beside Stop; summaries and cards count the limit from the start. This fetches llama.cpp b13361 and Unsloth’s NVIDIA Nemotron 3.5 Bolt E4B UD-Q4_K_XL from GitHub and Hugging Face. Allow 5.5 GB free disk space and roughly 6 GB of available memory in addition to the app and OS. No provider key, Python, GPU toolkit or persistent service is required.
3. Use a copy of `localProvider` as the primary provider and save it via the existing settings path. Detect it with `isLocalProvider(provider)`. Keep the reserved URL, model and protocol together. The URL is an internal identifier. Skip key editing and do not delete saved external credentials when switching. Use the existing `generate` and `solveQuiz` functions. Local Study ignores cloud fallbacks and their quotas.

| Platform | Downloaded runtime |
| --- | --- |
| Linux x86-64 | Ubuntu Vulkan build, 28.9 MB. Uses compatible devices when available and can run on CPU. |
| macOS Apple silicon | Metal build, 17.6 MB. |
| Windows x64 | CPU build, 27.4 MB. |
| Other systems or ordinary web pages | Use an external provider. |

The model is 5,060,482,240 bytes. Files live in `~/.zenrich/local-ai` (Windows `%USERPROFILE%\.zenrich\local-ai`). Remove that directory while Zenrich and Edge are closed to reclaim space. See [third-party notices](../THIRD_PARTY_NOTICES.md).

## Pictures in quizzes

`mmproj-Q8_0.gguf` (559,875,776 bytes, from the same pinned Hugging Face revision) lets the same model look at pictures. It is optional: `prepareLocal(signal, onProgress, true)` downloads it, `localStatus().vision` says whether it is there, and the engine is `ready` without it. The helper loads it only once a request has pictures, by starting the server again with `--mmproj`; later text requests share that server until it goes idle.

The model card lists text only, so its reading was measured before this was offered. On 2026-12-27 it answered 88 made-up four-choice questions in the format Zenrich sends, on hosted Linux runners without a GPU: 47 were right, where guessing gives 22. Simple shapes were always right (16 of 16) and the tallest bar of a chart mostly (12 of 16). Venn diagrams were right half the time (8 of 16), and seven-segment digits were no better than guessing (11 of 40). It called 54 answers certain, 18 of them wrong. A question took about 22 seconds. Putting the pictures first, or each beside its choice, was no better. Of 32 written and checkbox questions it got 27 right: it read bar charts and printed numbers into a written answer (15 of 16) and picked all matching shapes or bars (12 of 12), but none of 4 seven-segment digits.

`src/study/quiz-pictures.ts` runs in the private collector: it reads the pictures the quiz page shows, draws them on white and saves them with the run's prepared request. A picture that cannot be read is left out. `solveQuiz` sends them after the quiz text, each after a line such as `Picture: q1 choice 2`, and asks once more without them if the model refuses. When a quiz marks more figures than there are pictures, the answer is still submitted so the run goes on, but it is listed as one to check and says that the figure was not seen. A wrong written or checkbox answer is not tried again.

## Assistant chat

The chat gives the bundled model the same read-only tools as an online one (`src/ai/agent`), with limits of its own (`LIMITS.local`): five lookup rounds, 16,000 characters of conversation and results, and answers up to 1,536 tokens. The saved connection's smaller budget applies to quizzes, summaries and cards only.

- It is a conversation first. The instruction (`CONVERSATION` in `src/ai/agent/index.ts`) asks for ordinary replies from the model's own knowledge, and for a lookup only when the student asks about their lectures. The list of pages is part of the instruction, so the server keeps it cached between turns. An online service gets only the number of pages and the name of the open lecture until the model looks something up.
- Left to choose, the model answered many course questions from memory. `StudyTools.asksAbout` therefore decides in code: a message that names a lecture or a course, or a question about a term that comes up in only a few pages, must start with a lookup (`tool_choice: "required"`). An outside model is held to the same rule in its own protocol's form, and asked again without it if the service refuses. Any other first reply is free. If the bundled model cites lines nobody read, or speaks of the lectures without having opened one, it is thrown away and started again with a required lookup. If a first lookup finds nothing, the next reply must be a lookup too.
- The chat style made lecture answers short and uncited, so each lookup result ends with a reminder (`ANSWER_NOW`) to answer in full and name the lines.
- When nothing was read, citations to unread lines are removed from the answer. Short refs outside a citation are replaced with the page's title.
- When a search finds several pages, it shows those of at most 2,000 characters whole. It also finds two-letter abbreviations, and tells the model to try other words in the language of the materials when nothing matches.
- After the answer, `src/ai/agent/review.ts` compares each cited sentence with its lines. It widens a citation that says only part of the sentence, and replaces one whose lines share almost nothing with it when lines read for this answer clearly fit. It compares wording, not meaning, and never changes the sentences.
- The instruction asks the model to stay close to the cited line and keep each year, number and role with its owner. On 36 test questions, one try each, answers with a fault fell from 17 to 8, and on the 12 of them never used for tuning from 6 to 2 (graded without knowing which version wrote them). Contradictions and swapped terms still happen, so students should open the citations.
- When a Japanese question gets an answer that is mostly not Japanese, `lacksJapanese` in `src/ai/agent/index.ts` has the model write it once more. If that fails, the first answer stays. Questions that ask for another language are left alone.
- Tool definitions stay in every request, because removing them changes the start of the prompt and forces the server to read all of it again.
- Results leave out transcript times and blank lines, but keep the page's own line numbers. A search returns at least two lines either side of each hit. The best hits then grow to whole sentences, further after the hit than before it (`AFTER`, `BEFORE`), up to 2,400 characters for all of them (`WIDE`). A narrow read is widened too. The model otherwise answers from half of an explanation, and being told to read around the matches did not change that. A long read stops at a line boundary and says where to continue; a read of a whole page must go on while there is room. A page longer than that is answered from its first part, and the answer says so.
- Pages are named by their short ref (S2). Page IDs also work.

### Testing answers outside the app

A run of the engine predicts the packaged app only when its requests are the same. Pass pages newest first, as the app does, and sort the JSON keys, because the desktop bridge (Rust `serde_json`) sorts them and tool definitions are part of the prompt. With both, all 24 answers had the same words as the 0.6.20 app. The first answer after the model starts can differ from later ones to the same question, so repeat a question before calling a change a fix.

## Summary API

Import `summaryContext` and `summarize` from `src/ai/summary.ts`. Pass the selected `settings.provider`, a list of notes with `id`, `title`, `body` and optional `sourceUrl`, and optional `{ language, maxChars }`. The default asks for the language of the material. The requested character count includes citations and is a model instruction. The engine returns the complete answer without cutting it to length.

Use `summaryContext(provider, notes, options)` for the source list, exact user prompt and input error. Include `systemPrompt(provider)` when previewing both messages. Call `await summarize(provider, notes, signal, options)` after an explicit request. It resolves to a string. Missing text, an over-budget prompt or cancellation stops the request. The call uses only the selected provider and has no automatic retry. Make cards follows the Settings choice and can pick the other route on its own screen (`cardChoice` in `src/ai/cards.ts`).

In the app, **AI assistant → Options → Summarize pages** (selected sources) and **Library → page → Summarize** (the open page) call it through `src/ui/Summary.tsx`.

## Setup contract

- `localSupported()` checks the client transport only. `localStatus()` queries the helper without downloading. Missing, outdated or disconnected helpers may reject. An unsupported platform returns `unsupported`.
- Each status has `{ state, model, asset, bytes, total }`. A missing asset yields `missing`. Progress reports `downloading` or `verifying` with byte counts per `runtime` or `model` asset. Counts restart on asset change. Fast stages can finish between polls. Success reports and resolves to `ready`.
- Readiness checks file presence and size. Setup and generation verify the pinned SHA-256 digests. Invalid or incomplete files cannot run. Retry setup to repair the cache. Completed assets can be reused. Interrupted transfers restart from the beginning.
- Pass an AbortSignal to stop setup or generation. The promise rejects on cancellation or failure. Show the error and allow explicit retry. Generation never initiates downloads, accepts partial answers or falls back to cloud services.

The native host starts a temporary authenticated loopback server on the first request and bypasses HTTP proxies. The server ends after 90 seconds without a request (`IDLE_SECONDS` in `local-speech/local_ai.py`), on cancellation, or when the app closes, and its memory is released. The desktop app keeps its helper between requests, so a lookup, the answer after it and a quick follow-up share one loaded model and its prompt cache. Each start rechecks both files and extracts a fresh runtime. That copy (about 73 MB, `run-*`) is removed when the server ends. A helper that is killed cannot do that, so the next start or setup removes copies left behind: a lock file, held open by the helper and its server, shows which are in use, and those stay. Copies from versions before 0.6.21 (`tmp*`) have no lock and go when they are a day old and no program runs from them. Edge connects anew for every request and always starts cold. A single 16,384-token context uses quantized K/V caches and disables weight repacking to limit resident memory. Measured on Apple silicon, it adds about 70 MB over 8,192 tokens. Japanese lecture transcripts take about 0.72 tokens per character, so the 12,000-character input budget used to overflow 8,192 tokens. Token overflow stops generation without silently dropping source text.

Desktop Study answers short quizzes with the same connection. The first request is unconstrained, and replies are read leniently: a choice number with the option label copied into `text`, numeric strings, circled marks and zero-based numbers are all repaired. The bundled model made the first of these slips on a real quiz. If the reply still cannot be used, one retry passes a JSON schema (`schema` in `ai-generate`), which the helper sends to llama.cpp as `response_format`. Constrained decoding is not the default because it chose worse answers in the same measurements.

When the question and complete lecture exceed the budget, a single-choice quiz is answered from the most related passages; other question types pause instead of being shortened.

## Transcription setup

Lecture transcription runs through the same helper with Qwen3-ASR (about 940 MB). Its models still download on the first transcript; **Settings → AI and transcription → Lecture transcription → Download now** does it ahead of time. In the desktop app this is the `prepareSpeech` collector task; in Edge it calls the helper's `prepare` directly. A successful check from either path is remembered in `localStorage` (`zenrich.speech-ready`, `markSpeechReady` in `src/archive/audio.ts`) as a hint for the badge and the transcripts row only; every transcript verifies the files again.
