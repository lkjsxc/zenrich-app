import { RunTranscripts } from "./StudyPanel";

/**
 * Transcript, beside the university page: lecture transcription on this
 * computer. This panel is the one place for transcription controls in the
 * browser; on-device live transcription adds its controls below
 * RunTranscripts, inside `.helper-transcript`, and nowhere else.
 */
export function TranscriptPanel() {
  return (
    <div className="helper-transcript" id="browser-transcript-body">
      <p className="small muted helper-intro">
        Lectures are transcribed on this computer and saved to Library with
        their times. Nothing is uploaded.
      </p>
      <RunTranscripts />
    </div>
  );
}
