// The message box under the conversation: what is typed, the files that go
// with it, and where it is sent. Files come from the button, a drop anywhere
// on the conversation, or a paste.
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowUp,
  CornerDownRight,
  FileText,
  FileWarning,
  ListPlus,
  LoaderCircle,
  Paperclip,
  Square,
  X,
} from "lucide-react";
import { DOCUMENT_ACCEPT } from "../../core/document-formats";
import { FOLLOW_KEY, SEND_KEY, isSendKey } from "../send-key";
import {
  MAX_FILES,
  addFiles,
  removeFile,
  stop,
  type ChatFile,
} from "../../ai/assistant-session";

export const fileSize = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Drop and paste handlers for an area that takes files. */
export function useFileDrop(onFiles: (files: File[]) => void) {
  const [dropping, setDropping] = useState(false);
  const carries = (e: React.DragEvent) =>
    e.dataTransfer.types.includes("Files");
  return {
    dropping,
    area: {
      onDragOver: (e: React.DragEvent) => {
        if (!carries(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDropping(true);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setDropping(false);
      },
      onDrop: (e: React.DragEvent) => {
        setDropping(false);
        if (!carries(e)) return;
        e.preventDefault();
        onFiles([...e.dataTransfer.files]);
      },
      onPaste: (e: React.ClipboardEvent) => {
        const files = [...e.clipboardData.files];
        if (!files.length) return;
        // Copied from an office program, text comes with a picture of itself.
        if (e.clipboardData.types.includes("text/plain")) return;
        e.preventDefault();
        onFiles(files);
      },
    },
  };
}

function Chip({ file }: { file: ChatFile }) {
  const Icon =
    file.status === "reading"
      ? LoaderCircle
      : file.status === "failed"
        ? FileWarning
        : FileText;
  return (
    <li className={`file-chip ${file.status}`}>
      <Icon
        size={16}
        className={file.status === "reading" ? "spin" : undefined}
        aria-hidden="true"
      />
      <span className="file-text">
        <span className="file-name" title={file.name}>
          {file.name}
        </span>
        <small>
          {file.status === "failed"
            ? file.error
            : file.status === "reading"
              ? file.progress || "Reading its text…"
              : fileSize(file.size) +
                (file.gaps
                  ? ` · no text found on ${file.gaps} ${file.gaps === 1 ? "page or picture" : "pages or pictures"}`
                  : "")}
        </small>
      </span>
      <button
        type="button"
        className="icon-button"
        aria-label={`Remove ${file.name}`}
        title="Remove"
        onClick={() => removeFile(file.id)}
      >
        <X size={14} />
      </button>
    </li>
  );
}

export function Composer({
  draft,
  setDraft,
  files,
  busy,
  blocked,
  destination,
  input,
  onSend,
  onFollowUp,
  onNotice,
}: {
  draft: string;
  setDraft: (text: string) => void;
  /** Files waiting to go with the next message. */
  files: readonly ChatFile[];
  busy: boolean;
  /** Why nothing can be sent, such as a missing key. */
  blocked?: string;
  /** Where the message goes, at the left under the text. */
  destination: ReactNode;
  input: RefObject<HTMLTextAreaElement | null>;
  onSend: () => void;
  onFollowUp: () => void;
  onNotice: (text: string) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  // As tall as its text, up to the limit in the style sheet.
  useLayoutEffect(() => {
    const box = input.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [draft, input]);

  const reading = files.some((f) => f.status === "reading");
  const failed = files.some((f) => f.status === "failed");
  // An answer in progress cannot take files: it was asked without them.
  const holdUp = busy
    ? files.length
      ? "Added files go with your next message, after this answer."
      : ""
    : reading
      ? "Reading the added file. You can send when it is done."
      : failed
        ? "Remove the file that could not be read to send."
        : files.length > MAX_FILES
          ? `One message can carry ${MAX_FILES} files. Remove some to send.`
          : (blocked ?? "");
  const ready = !!draft.trim() && !holdUp;
  const send = () => ready && onSend();
  const follow = () => ready && onFollowUp();
  return (
    <div className="chat-foot">
      <form
        className={"chat-composer" + (busy ? " busy" : "")}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {files.length > 0 && (
          <ul className="chat-files" aria-label="Files for this message">
            {/* The list scrolls when it is long: what needs a decision is on top. */}
            {[
              ...files.filter((f) => f.status === "failed"),
              ...files.filter((f) => f.status !== "failed"),
            ].map((f) => (
              <Chip key={f.id} file={f} />
            ))}
          </ul>
        )}
        <textarea
          ref={input}
          rows={1}
          value={draft}
          maxLength={8000}
          aria-label="Message"
          aria-describedby="chat-keys"
          placeholder={
            busy
              ? "Steer this answer, or queue a follow-up…"
              : "Message the assistant…"
          }
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && busy) {
              e.preventDefault();
              stop();
              return;
            }
            const queue =
              busy &&
              e.key === "Enter" &&
              e.altKey &&
              !e.nativeEvent.isComposing;
            if (!queue && !isSendKey(e)) return;
            e.preventDefault();
            if (queue) follow();
            else send();
          }}
        />
        <div className="chat-bar">
          {destination}
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            accept={DOCUMENT_ACCEPT}
            aria-label="Files to add"
            onChange={(e) => {
              const notice = addFiles([...(e.target.files ?? [])]);
              e.target.value = "";
              if (notice) onNotice(notice);
              input.current?.focus();
            }}
          />
          <button
            type="button"
            className="button quiet chat-attach"
            aria-label="Add files"
            title="Add files to your message (or drop or paste them)"
            onClick={() => picker.current?.click()}
          >
            <Paperclip size={16} aria-hidden="true" />
            <span>Add files</span>
          </button>
          {busy ? (
            <>
              <button
                type="submit"
                className="button quiet"
                disabled={!ready}
                title={`Correct the running answer at its next step (${SEND_KEY})`}
              >
                <CornerDownRight size={15} aria-hidden="true" />
                Steer
              </button>
              <button
                type="button"
                className="button quiet"
                disabled={!ready}
                title={`Ask this after the current answer (${FOLLOW_KEY})`}
                onClick={follow}
              >
                <ListPlus size={15} aria-hidden="true" />
                Follow up
              </button>
              <button
                type="button"
                className="button primary chat-send stop"
                aria-label="Stop"
                title="Stop (Esc)"
                onClick={stop}
              >
                <Square size={14} fill="currentColor" />
              </button>
            </>
          ) : (
            <button
              type="submit"
              className="button primary chat-send"
              aria-label="Send"
              title={holdUp || `Send (${SEND_KEY})`}
              disabled={!ready}
            >
              <ArrowUp size={18} />
            </button>
          )}
        </div>
      </form>
      <p className="small chat-hint">
        {holdUp && <span role="status">{holdUp}</span>}
        <span id="chat-keys" className={holdUp ? "sr-only" : "muted"}>
          {busy
            ? `${SEND_KEY} steers this answer · ${FOLLOW_KEY} queues a follow-up · Esc stops`
            : `${SEND_KEY} sends · Enter starts a new line`}
        </span>
      </p>
    </div>
  );
}
