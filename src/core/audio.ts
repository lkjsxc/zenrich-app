export const AUDIO_RATE = 16000;
export const AUDIO_CHUNK_SECONDS = 120;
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
