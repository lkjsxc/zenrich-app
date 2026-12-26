/** Text written in an SVG, one line per text element. */
function writtenText(root: Element) {
  const lines: string[] = [];
  for (const el of root.querySelectorAll("text, foreignObject")) {
    if (el.parentElement?.closest("text, foreignObject")) continue;
    const line = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (line) lines.push(line);
  }
  return lines.join("\n");
}

const UNITS: Record<string, number> = {
  px: 1,
  pt: 4 / 3,
  pc: 16,
  mm: 96 / 25.4,
  cm: 96 / 2.54,
  in: 96,
};
const pixels = (value: string | null) => {
  const m = value
    ?.trim()
    .match(/^(\d*\.?\d+(?:e[+-]?\d+)?)(px|pt|pc|mm|cm|in)?$/i);
  return m ? Number(m[1]) * UNITS[(m[2] ?? "px").toLowerCase()] : 0;
};

/** The size to draw at: large enough for OCR, small enough for a canvas. */
export function svgSize(root: Element) {
  const box = (root.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const boxed = box.length === 4 && box[2] > 0 && box[3] > 0;
  let width = pixels(root.getAttribute("width")),
    height = pixels(root.getAttribute("height"));
  if (boxed && !(width && height)) {
    if (width) height = (width * box[3]) / box[2];
    else if (height) width = (height * box[2]) / box[3];
    else [, , width, height] = box;
  }
  // What a browser uses for a picture that states no size.
  width ||= 300;
  height ||= 150;
  const scale = Math.min(
    Math.max(1, Math.min(4, 1600 / Math.max(width, height))),
    Math.sqrt(16_000_000 / (width * height)),
    8000 / Math.max(width, height),
  );
  return {
    boxed,
    width,
    height,
    drawnWidth: Math.max(1, Math.round(width * scale)),
    drawnHeight: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Read an SVG's own text and draw it for OCR, because lettering is often saved
 * as outlines. The browser draws it as an image, so nothing in it can run or
 * load another address.
 */
export async function openSvg(source: string, signal: AbortSignal) {
  const doc = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = doc.documentElement;
  if (root.localName !== "svg" || doc.querySelector("parsererror"))
    throw new Error("This SVG picture is damaged and could not be opened.");
  const text = writtenText(root);
  // WebKit refuses to hand back the pixels of a drawing with embedded HTML.
  root.querySelectorAll("foreignObject").forEach((el) => el.remove());
  const size = svgSize(root);
  if (!size.boxed)
    root.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
  root.setAttribute("width", String(size.drawnWidth));
  root.setAttribute("height", String(size.drawnHeight));
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () =>
      reject(new Error("This SVG picture could not be drawn."));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
  });
  signal.throwIfAborted();
  const canvas = document.createElement("canvas");
  canvas.width = size.drawnWidth;
  canvas.height = size.drawnHeight;
  const ctx = canvas.getContext("2d")!;
  const draw = () => {
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  };
  draw();
  if (root.querySelector("image")) {
    // WebKit reports the drawing as loaded before pictures inside it are
    // decoded; the first draw starts that, a later one shows them.
    await new Promise((resolve) => setTimeout(resolve, 300));
    draw();
  }
  return { text, canvas };
}

/** The drawing's own text first, then what OCR saw in it. */
export const joinSvgText = (text: string, recognized: string) =>
  [
    text,
    recognized && text
      ? `### Text recognized from the drawing\n\n${recognized}`
      : recognized,
  ]
    .filter(Boolean)
    .join("\n\n");
