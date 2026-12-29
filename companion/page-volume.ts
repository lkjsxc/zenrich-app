/**
 * The student's video volume, inside a ZEN Study page. The desktop app
 * evaluates this in Zenrich's isolated world of the tab each time a page has
 * loaded, before a Study run attaches, and when the volume is changed.
 *
 * Study builds a new player for each material, in a frame, and a player sets
 * a volume of its own while it starts. Media events reach their document in
 * the capture phase, so one listener per document covers every later video.
 * The student may still change the open video in Study's own player: that
 * change is left alone until the next video, or the next change in Zenrich.
 */
/** How soon after a click, drag, wheel or key a change is the student's. */
const INPUT_MS = 1500;
/** A player that insists on its own volume wins in the end: no endless loop. */
const TRIES = 20;

type Seen = { ready: number; student: boolean; tries: number };

export function createPageVolume(doc: Document) {
  let level: number | null = null,
    input = -Infinity;
  const hooked = new WeakSet<Document>();
  let seen = new WeakMap<HTMLMediaElement, Seen>();
  /** Muted by the student in Study's player, for the open video only. */
  const silenced = new WeakSet<HTMLMediaElement>();
  const stateOf = (media: HTMLMediaElement) => {
    let s = seen.get(media);
    if (!s) {
      s = {
        ready: media.readyState > 0 ? Date.now() : Infinity,
        student: false,
        tries: 0,
      };
      seen.set(media, s);
    }
    return s;
  };
  const off = (media: HTMLMediaElement) =>
    level !== null && Math.abs(media.volume - level) > 0.001;
  const apply = (media: HTMLMediaElement) => {
    if (stateOf(media).student) return;
    if (off(media)) media.volume = level!;
    if (level && silenced.delete(media)) media.muted = false;
  };
  /** Frames have their own realms, so compare names, not classes. */
  const mediaOf = (event: Event) => {
    const target = event.target as Element | null;
    return /^(VIDEO|AUDIO)$/.test(target?.tagName ?? "")
      ? (target as HTMLMediaElement)
      : undefined;
  };
  const onMedia = (event: Event) => {
    const media = mediaOf(event);
    if (!media) return;
    // The same player may load the next video.
    if (event.type === "loadstart") seen.delete(media);
    const state = stateOf(media);
    if (event.type === "loadedmetadata") state.ready = Date.now();
    if (event.type === "volumechange") {
      const byHand = input > state.ready && Date.now() - input < INPUT_MS;
      if (!media.muted) silenced.delete(media);
      else if (byHand) {
        silenced.add(media);
        state.student = true;
      }
      if (off(media)) {
        if (byHand) state.student = true;
        else if (++state.tries > TRIES) return;
      }
    }
    apply(media);
  };
  const onInput = (event: Event) => {
    if (event.type !== "pointermove" || (event as PointerEvent).buttons)
      input = Date.now();
  };
  const frame = (element: Element) => {
    try {
      const inner = (element as HTMLIFrameElement).contentDocument;
      if (inner) hook(inner);
    } catch {
      /* Another site's frame. */
    }
  };
  const hook = (d: Document) => {
    if (!hooked.has(d)) {
      hooked.add(d);
      for (const type of [
        "loadstart",
        "loadedmetadata",
        "play",
        "playing",
        "volumechange",
      ])
        d.addEventListener(type, onMedia, true);
      for (const type of ["pointerdown", "pointermove", "wheel", "keydown"])
        d.addEventListener(type, onInput, { capture: true, passive: true });
      d.addEventListener(
        "load",
        (event) => {
          const target = event.target as Element | null;
          if (target?.tagName === "IFRAME") frame(target);
        },
        true,
      );
    }
    d.querySelectorAll<HTMLMediaElement>("video, audio").forEach(apply);
    d.querySelectorAll("iframe").forEach(frame);
  };
  return {
    /** 0–1, or null to leave players alone. */
    set(next: number | null) {
      // Also asked again for a page that already has it: keep what the
      // student did in the player unless the volume really changed.
      if (next !== level) seen = new WeakMap();
      level = next;
      hook(doc);
      return JSON.stringify({ ok: true });
    },
  };
}
