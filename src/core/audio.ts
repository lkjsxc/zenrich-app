export const AUDIO_RATE = 16000;
export const AUDIO_CHUNK_SECONDS = 120;
// Seconds at the end of a section in which to look for a pause.
const PAUSE_SEARCH_SECONDS = 10;

// Where the section that begins at sample `from` ends: in the middle of the
// longest pause of its last seconds, so that words and sentences stay whole.
// This is the rule of pause_end in local-speech/server.py.
export function sectionEnd(samples: Float32Array, from: number) {
  const end = from + AUDIO_CHUNK_SECONDS * AUDIO_RATE;
  if (end >= samples.length) return samples.length;
  const hop = AUDIO_RATE / 50;
  const first = end - PAUSE_SEARCH_SECONDS * AUDIO_RATE;
  const energy: number[] = [];
  for (let at = first; at < end; at += hop) {
    let sum = 0;
    for (let i = at; i < at + hop; i++) sum += samples[i] ** 2;
    energy.push(sum);
  }
  const low = Math.min(...energy);
  const mean = energy.reduce((a, b) => a + b, 0) / energy.length;
  const limit = Math.min(Math.max(4 * low, mean / 1000), mean / 30);
  let longest = 0,
    middle = 0,
    start = -1;
  [...energy, Infinity].forEach((value, i) => {
    if (value <= limit) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      if (i - start > longest) {
        longest = i - start;
        middle = Math.floor((start + i + 1) / 2);
      }
      start = -1;
    }
  });
  // Without a clear pause, the quietest moment still spares most words.
  return first + hop * (middle || energy.indexOf(low) + 1);
}
export function timeLabel(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
export function wavFile(samples: Float32Array, name = "audio.wav") {
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(bytes);
  const str = (at: number, s: string) =>
    [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, bytes.byteLength - 8, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, AUDIO_RATE, true);
  v.setUint32(28, AUDIO_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  samples.forEach((x, i) =>
    v.setInt16(
      44 + i * 2,
      Math.round(Math.max(-1, Math.min(1, x)) * (x < 0 ? 32768 : 32767)),
      true,
    ),
  );
  return new File([bytes], name, { type: "audio/wav" });
}
export async function decodeRecording(blob: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  const context = new AudioContext({ sampleRate: AUDIO_RATE });
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    signal.throwIfAborted();
    if (decoded.duration > 3600 || decoded.numberOfChannels > 2)
      throw new Error(
        "For transcription, split recordings longer than one hour or use mono/stereo audio.",
      );
    const mono = new Float32Array(decoded.length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const values = decoded.getChannelData(channel);
      for (let i = 0; i < values.length; i++)
        mono[i] += values[i] / decoded.numberOfChannels;
    }
    if (decoded.sampleRate !== AUDIO_RATE)
      throw new Error(
        "This browser could not decode audio at 16 kHz. Use a recent Edge or Chrome, or import a 16 kHz WAV file.",
      );
    return mono;
  } catch (e) {
    if (e instanceof DOMException && e.name === "EncodingError")
      throw new Error(
        "This browser cannot decode the recording. Convert it to WAV, MP3, or M4A and try again.",
      );
    throw e;
  } finally {
    await context.close();
  }
}
