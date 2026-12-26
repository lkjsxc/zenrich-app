import { readMaterial } from "../archive/source";
import {
  decodeDocumentText,
  documentFilename,
  identifyDocument,
} from "../core/document-formats";
import { openSvg } from "../core/svg-picture";
import { MAX_PICTURES, type Picture, type PictureSource } from "../ai/pictures";

const MAX_BYTES = 10 * 1024 * 1024;
/**
 * The helper takes 1 MB per request. Its model reads a picture as a few tiles:
 * 256 pixels served choices as well as 512 did, in two thirds of the time
 * (measured 2026-12-27, 44 made-up questions).
 */
const LOCAL = { choice: 256, figure: 512, total: 700_000, each: 150_000 };
const ONLINE = {
  choice: 1024,
  figure: 1024,
  total: 2_000_000,
  each: 500_000,
};

async function open(file: File, signal: AbortSignal) {
  const { format, extension } = await identifyDocument(file);
  if (format !== "image") throw new Error("Not a picture.");
  return extension === "svg"
    ? (
        await openSvg(
          decodeDocumentText(await file.arrayBuffer(), file.type),
          signal,
        )
      ).canvas
    : createImageBitmap(file);
}

/** Drawn on white, because a transparent picture would turn black. */
function draw(
  image: HTMLCanvasElement | ImageBitmap,
  side: number,
  each: number,
) {
  const scale = Math.min(1, side / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  try {
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png");
    // A photo is far smaller as JPEG; line art is not.
    return png.length <= each ? png : canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/**
 * Fetch the pictures a quiz shows, through the signed-in Study reader. One
 * that cannot be read is left out: the quiz is then answered as before,
 * without seeing it. Addresses are signed, so no error here may name them.
 */
export async function quizPictures(
  sources: PictureSource[],
  local: boolean,
  signal: AbortSignal,
): Promise<Picture[]> {
  const limit = local ? LOCAL : ONLINE;
  const pictures: Picture[] = [];
  let total = 0;
  for (const { at, url } of sources.slice(0, MAX_PICTURES)) {
    signal.throwIfAborted();
    try {
      const response = await readMaterial(url, signal);
      const blob = await response.blob();
      if (blob.size > MAX_BYTES) continue;
      const image = await open(
        new File([blob], documentFilename(url), {
          type: response.headers.get("content-type") ?? "",
        }),
        signal,
      );
      try {
        const drawn = draw(
          image,
          at.includes("choice") ? limit.choice : limit.figure,
          limit.each,
        );
        const [, type, data] = drawn.match(/^data:([^;]+);base64,(.+)$/)!;
        if (total + data.length > limit.total) break;
        total += data.length;
        pictures.push({ at, type: type as Picture["type"], data });
      } finally {
        if ("close" in image) image.close();
        else image.width = image.height = 0;
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  return pictures;
}
