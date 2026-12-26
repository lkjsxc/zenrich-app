// Bump when previously cached documents need another complete extraction.
export const DOCUMENT_EXTRACTION_VERSION = 3;
/** Version 3 changed only these: PDF character maps, and furigana in Word and ODF. */
const CHANGED_IN_3 = ["pdf", "docx", "odt", "odp", "ods"];
/** Whether the current extractor would read a collected file the same way. */
export const extractionIsCurrent = (item: {
  extractionVersion?: number;
  format?: string;
}) =>
  item.extractionVersion === DOCUMENT_EXTRACTION_VERSION ||
  (item.extractionVersion === 2 &&
    !!item.format &&
    !CHANGED_IN_3.includes(item.format));
export const DOCUMENT_EXTENSIONS = [
  "pdf",
  "docx",
  "pptx",
  "xlsx",
  "odt",
  "odp",
  "ods",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "bmp",
  "gif",
  "svg",
  "txt",
  "md",
  "markdown",
  "csv",
  "tsv",
  "vtt",
  "srt",
  "html",
  "htm",
  "xhtml",
  "json",
  "xml",
] as const;
export const DOCUMENT_ACCEPT = DOCUMENT_EXTENSIONS.map((e) => `.${e}`).join(
  ",",
);
export const DOCUMENT_LINK = new RegExp(
  `\\.(${DOCUMENT_EXTENSIONS.join("|")}|doc|ppt|xls|rtf|epub|tiff?)(?:[?#]|$)`,
  "i",
);
/** A picture format this app reads, by extension. */
export const IMAGE_EXTENSION = /^(png|jpe?g|webp|bmp|gif|svg)$/;
/** A picture embedded in a page as data. */
export const INLINE_IMAGE =
  /^data:image\/(?:(?:png|jpeg|webp|bmp|gif);base64,[a-z0-9+/=\s]+|svg\+xml[^,]*,.+)$/is;
/** Its bytes. The app's content policy does not let it fetch a data address. */
export function inlineImage(url: string) {
  const [, type, settings, data] = url.match(/^data:([^;,]+)([^,]*),(.*)$/s)!;
  // Like a browser, keep a stray "%" (width="100%") as it is.
  const plain = data.replace(/(?:%[0-9a-f]{2})+/gi, (part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  return new Blob(
    [
      /;base64$/i.test(settings.trim())
        ? Uint8Array.from(atob(plain.replace(/\s/g, "")), (c) =>
            c.charCodeAt(0),
          )
        : plain,
    ],
    { type: type.toLowerCase() },
  );
}
/** An SVG file starts with its root, after an optional prolog. */
const SVG_START =
  /^\uFEFF?\s*(?:<\?xml[^>]*>\s*|<!--.*?-->\s*|<!DOCTYPE\s+svg[^[>]*(?:\[.*?\]\s*)?>\s*)*<svg[\s>]/is;
export type DocumentFormat = "pdf" | "image" | "office" | "html" | "text";
const mimeExtensions: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "text/html": "html",
  "application/xhtml+xml": "xhtml",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "text/vtt": "vtt",
  "application/json": "json",
  "application/xml": "xml",
  "text/xml": "xml",
};
export function documentFilename(url: string, disposition = "") {
  const encoded = disposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/i)?.[1];
  const ordinary = disposition.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  if (url.startsWith("data:")) return "inline-image";
  let name =
    ordinary?.[1] ||
    ordinary?.[2] ||
    new URL(url).pathname.split("/").pop() ||
    "material";
  if (encoded) name = encoded;
  try {
    name = decodeURIComponent(name);
  } catch {
    /* Keep a literal filename. */
  }
  return name.trim().split(/[\\/]/).pop() || "material";
}
export async function identifyDocument(
  file: File,
): Promise<{ format: DocumentFormat; extension: string }> {
  const bytes = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  const ascii = new TextDecoder().decode(bytes);
  const starts = (...values: number[]) =>
    values.every((v, i) => bytes[i] === v);
  const mime = file.type.split(";")[0].toLowerCase().trim();
  let ext = file.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() || "";
  // Signatures take precedence over a misleading download URL or MIME type.
  if (ascii.includes("%PDF-")) ext = "pdf";
  else if (starts(0x89, 0x50, 0x4e, 0x47)) ext = "png";
  else if (starts(0xff, 0xd8, 0xff)) ext = "jpg";
  else if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP")
    ext = "webp";
  else if (/^GIF8[79]a/.test(ascii)) ext = "gif";
  // "BM" alone also starts ordinary text ("BM25…", "BMI,…"). Every BMP info
  // header is shorter than 256 bytes, so its size field ends in three zeros.
  else if (
    ascii.startsWith("BM") &&
    bytes[15] === 0 &&
    bytes[16] === 0 &&
    bytes[17] === 0
  )
    ext = "bmp";
  else if (starts(0xd0, 0xcf, 0x11, 0xe0))
    throw new Error(
      "This is a legacy Office or encrypted document. Save an unencrypted DOCX, PPTX, XLSX, or PDF copy and import it.",
    );
  else if (starts(0x50, 0x4b, 0x03, 0x04))
    return {
      format: "office",
      extension: /^(docx|pptx|xlsx|odt|odp|ods)$/.test(ext) ? ext : "zip",
    };
  else if (SVG_START.test(ascii)) ext = "svg";
  else if (/^\s*(?:<!doctype\s+html|<html[\s>])/i.test(ascii)) ext = "html";
  else if (
    mimeExtensions[mime] &&
    (!DOCUMENT_EXTENSIONS.some((e) => e === ext) ||
      !["text/plain", "application/xml"].includes(mime))
  )
    ext = mimeExtensions[mime];
  if (ext === "pdf") return { format: "pdf", extension: ext };
  if (IMAGE_EXTENSION.test(ext)) return { format: "image", extension: ext };
  if (/^(docx|pptx|xlsx|odt|odp|ods)$/.test(ext))
    return { format: "office", extension: ext };
  if (/^(html?|xhtml)$/.test(ext)) return { format: "html", extension: ext };
  if (/^(txt|md|markdown|csv|tsv|vtt|srt|json|xml)$/.test(ext))
    return { format: "text", extension: ext };
  throw new Error(
    `Unsupported document format (${ext || mime || "unknown"}). Choose a PDF, DOCX, PPTX, XLSX, ODT, ODP, ODS, PNG/JPEG/WebP/BMP/GIF/SVG image, HTML, or text file. Convert legacy Office, RTF, TIFF and other formats to PDF first.`,
  );
}

/** Whether a GIF holds more than one picture. Only the first one is read. */
export function animatedGif(data: Uint8Array) {
  const table = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  const blocks = (at: number) => {
    while (data[at]) at += data[at] + 1;
    return at + 1;
  };
  let at = 13 + table(data[10]),
    pictures = 0;
  while (at < data.length)
    if (data[at] === 0x21) at = blocks(at + 2);
    else if (data[at] === 0x2c) {
      if (++pictures > 1) return true;
      at = blocks(at + 11 + table(data[at + 9]));
    } else break;
  return false;
}

export function decodeDocumentText(bytes: ArrayBuffer, mime = "") {
  const data = new Uint8Array(bytes);
  const declared = mime.match(/charset=["']?([^;"'\s]+)/i)?.[1];
  const encoding =
    data[0] === 0xff && data[1] === 0xfe
      ? "utf-16le"
      : data[0] === 0xfe && data[1] === 0xff
        ? "utf-16be"
        : declared;
  if (encoding) return new TextDecoder(encoding, { fatal: true }).decode(data);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    // Japanese course CSV/text exports frequently use Windows-31J.
    try {
      return new TextDecoder("shift_jis", { fatal: true }).decode(data);
    } catch {
      throw new Error(
        "The text encoding could not be read. Save a UTF-8 copy and import it; no partial text was saved.",
      );
    }
  }
}
