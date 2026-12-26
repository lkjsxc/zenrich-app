import { unzipSync } from "fflate";
import { IMAGE_EXTENSION } from "./document-formats";

type Options = {
  signal: AbortSignal;
  progress: (message: string) => void;
  recognize: (file: File, label: string) => Promise<string>;
};
const elements = (node: Document | Element, name: string) => [
  ...node.getElementsByTagNameNS("*", name),
];
const attribute = (node: Element, name: string) =>
  [...node.attributes].find((a) => a.localName === name)?.value ?? "";
const xml = (bytes: Uint8Array, name: string) => {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(source))
    throw new Error(
      `Unsupported XML declarations in ${name}. Export a PDF copy.`,
    );
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.getElementsByTagName("parsererror").length)
    throw new Error(
      `Damaged document part: ${name}. No partial document was saved.`,
    );
  return doc;
};
function xmlText(node: Node): string {
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  if (["del", "instrText", "rPh"].includes(el.localName)) return "";
  if (el.localName === "ruby") {
    // Word stores the reading before its base text.
    const part = (name: string) =>
      [...el.children]
        .filter((c) => c.localName === name)
        .map(xmlText)
        .join("");
    const reading = part("rt");
    return part("rubyBase") + (reading && `(${reading})`);
  }
  if (el.localName === "t") return el.textContent ?? "";
  if (["br", "cr"].includes(el.localName)) return "\n";
  if (el.localName === "tab") return "\t";
  const body = [...el.childNodes].map(xmlText).join("");
  return (
    body +
    (["p", "tr"].includes(el.localName)
      ? "\n"
      : el.localName === "tc"
        ? "\t"
        : "")
  );
}
function odfText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? "";
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  if (el.localName === "s") {
    const count = Number(attribute(el, "c") || 1);
    if (!Number.isInteger(count) || count < 1 || count > 10000)
      throw new Error("Invalid OpenDocument space count.");
    return " ".repeat(count);
  }
  if (el.localName === "tab") return "\t";
  if (el.localName === "line-break") return "\n";
  const body = [...el.childNodes].map(odfText).join("");
  if (el.localName === "ruby-text") return body && `(${body})`;
  return (
    body +
    (["p", "h", "table-row"].includes(el.localName)
      ? "\n"
      : el.localName === "table-cell"
        ? "\t"
        : "")
  );
}

/** Read the package's declared order, never ZIP or filename order. */
export async function extractOffice(
  file: File,
  options: Options,
): Promise<string> {
  options.signal.throwIfAborted();
  let expanded = 0,
    count = 0;
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: (entry) => {
      if (
        ++count > 10000 ||
        (expanded += entry.originalSize) > 150 * 1024 * 1024 ||
        entry.originalSize > 50 * 1024 * 1024
      )
        throw new Error(
          "The expanded document is too large. Split it into smaller files.",
        );
      if (entry.name.startsWith("/") || entry.name.split("/").includes(".."))
        throw new Error("Invalid document package path.");
      return true;
    },
  });
  const read = (path: string) => {
    if (!files[path])
      throw new Error(
        `Missing document part: ${path}. No partial document was saved.`,
      );
    return xml(files[path], path);
  };
  const resolve = (part: string, target: string) => {
    const u = new URL(target, `https://document.invalid/${part}`);
    if (u.origin !== "https://document.invalid")
      throw new Error(
        "The document uses external embedded content. Save a self-contained PDF copy.",
      );
    return decodeURIComponent(u.pathname.slice(1));
  };
  const relationships = (part: string) => {
    const slash = part.lastIndexOf("/");
    const path =
      part.slice(0, slash + 1) + "_rels/" + part.slice(slash + 1) + ".rels";
    return files[path]
      ? elements(read(path), "Relationship").map((r) => ({
          id: r.getAttribute("Id")!,
          type: r.getAttribute("Type")?.split("/").pop() ?? "",
          target: r.getAttribute("Target")!,
          external: r.getAttribute("TargetMode") === "External",
        }))
      : [];
  };
  const linked = (part: string, id: string) => {
    const rel = relationships(part).find((r) => r.id === id);
    if (!rel || rel.external)
      throw new Error(
        `Missing or external document relationship in ${part}. Export a PDF copy.`,
      );
    return resolve(part, rel.target);
  };
  const parts: string[] = [];
  let readable = false;
  const append = (label: string, value: string) => {
    readable ||= !!value.trim() && !value.startsWith("[No text recognized");
    parts.push(`## ${label}\n\n${value.trim() || "[Empty]"}`);
    if (parts.reduce((n, s) => n + s.length, 0) > 2_000_000)
      throw new Error(
        "Extracted text exceeds two million characters. Split the document; no text was omitted.",
      );
  };
  const visited = new Set<string>();
  let images = 0;
  const image = async (path: string, label: string) => {
    if (visited.has(path)) return;
    visited.add(path);
    if (!files[path]) throw new Error(`Missing embedded image: ${path}.`);
    if (!IMAGE_EXTENSION.test(path.split(".").pop()!.toLowerCase()))
      throw new Error(
        `Unsupported embedded image (${path}). Export a PDF copy so all content can be read.`,
      );
    if (++images > 100)
      throw new Error(
        "This document needs OCR on more than 100 images. Split it into smaller files.",
      );
    options.signal.throwIfAborted();
    options.progress(`${label} · Reading embedded image ${images}…`);
    const body = await options.recognize(
      new File([new Uint8Array(files[path])], path),
      label,
    );
    append(
      `${label} · Image ${images} · OCR`,
      body ||
        "[No text recognized in this image. Review the original illustration.]",
    );
  };
  const supplements = async (
    path: string,
    label: string,
    depth = 0,
  ): Promise<void> => {
    if (depth > 12)
      throw new Error("Too many nested document parts. Export a PDF copy.");
    for (const rel of relationships(path)) {
      if (
        ["oleObject", "package", "aFChunk", "audio", "video"].includes(rel.type)
      )
        throw new Error(
          `${label} contains an unsupported embedded ${rel.type}. Export the complete material to PDF.`,
        );
      const textParts = [
        "notesSlide",
        "footnotes",
        "endnotes",
        "header",
        "footer",
        "comments",
        "drawing",
        "chart",
        "diagramData",
        "diagramDrawing",
        "slideLayout",
        "slideMaster",
      ];
      if (rel.type !== "image" && !textParts.includes(rel.type)) continue;
      if (rel.external)
        throw new Error(
          `${label} uses external embedded content. Export a self-contained PDF copy.`,
        );
      const target = resolve(path, rel.target);
      if (rel.type === "image") {
        await image(target, label);
        continue;
      }
      if (visited.has(target)) continue;
      visited.add(target);
      options.signal.throwIfAborted();
      const doc = read(target);
      const text =
        rel.type === "chart"
          ? [...doc.getElementsByTagNameNS("*", "v")]
              .map((e) => e.textContent)
              .join("\n") +
            "\n" +
            xmlText(doc.documentElement)
          : xmlText(doc.documentElement);
      if (text.trim()) append(`${label} · ${rel.type}`, text);
      await supplements(target, label, depth + 1);
    }
  };
  if (files["word/document.xml"]) {
    const path = "word/document.xml",
      doc = read(path);
    if (elements(doc, "altChunk").length)
      throw new Error(
        "This Word document contains an unsupported embedded document. Export a PDF copy.",
      );
    append("Word document · full body", xmlText(doc.documentElement));
    await supplements(path, "Word document");
  } else if (files["ppt/presentation.xml"]) {
    const path = "ppt/presentation.xml",
      slides = elements(read(path), "sldId");
    if (!slides.length || slides.length > 500)
      throw new Error(
        "The presentation must have 1–500 slides. Split larger presentations.",
      );
    for (const [index, slide] of slides.entries()) {
      options.signal.throwIfAborted();
      const label = `Slide ${index + 1}/${slides.length}`;
      options.progress(`${label} · Extracting text and notes…`);
      const id = [...slide.attributes].find(
        (a) => a.localName === "id" && a.prefix,
      )?.value;
      const target = linked(path, id ?? "");
      append(label, xmlText(read(target).documentElement));
      await supplements(target, label);
    }
  } else if (files["xl/workbook.xml"]) {
    const path = "xl/workbook.xml",
      workbook = read(path),
      sheets = elements(workbook, "sheet");
    if (!sheets.length || sheets.length > 500)
      throw new Error(
        "The workbook must have 1–500 sheets. Split larger workbooks.",
      );
    const sharedRel = relationships(path).find(
      (r) => r.type === "sharedStrings",
    );
    const strings = sharedRel
      ? elements(read(resolve(path, sharedRel.target)), "si").map(xmlText)
      : [];
    for (const [index, sheet] of sheets.entries()) {
      options.signal.throwIfAborted();
      const label = `Sheet ${index + 1}/${sheets.length} · ${sheet.getAttribute("name")}`;
      options.progress(`${label} · Extracting all cells…`);
      const id = [...sheet.attributes].find((a) => a.localName === "id")?.value;
      const target = linked(path, id ?? ""),
        doc = read(target);
      const rows = elements(doc, "row")
        .map((row) =>
          elements(row, "c")
            .map((cell) => {
              const type = cell.getAttribute("t");
              const value = elements(cell, "v")[0]?.textContent ?? "";
              let body = type === "inlineStr" ? xmlText(cell) : value;
              if (type === "s") {
                if (
                  !/^\d+$/.test(value) ||
                  strings[Number(value)] === undefined
                )
                  throw new Error(`${label} contains a missing shared string.`);
                body = strings[Number(value)];
              }
              const formula = elements(cell, "f")[0];
              return `${cell.getAttribute("r") || "cell"}: ${body}${formula ? ` [formula: ${formula.textContent || "shared/array formula"}; cached value${value ? "" : " unavailable"}]` : ""}`;
            })
            .join("\t"),
        )
        .join("\n");
      append(label, rows);
      await supplements(target, label);
    }
  } else if (files["content.xml"] && files["mimetype"]) {
    const type = new TextDecoder().decode(files["mimetype"]);
    if (
      !/^application\/vnd\.oasis\.opendocument\.(text|presentation|spreadsheet)$/.test(
        type,
      )
    )
      throw new Error("Unsupported OpenDocument type. Export a PDF copy.");
    if (
      files["META-INF/manifest.xml"] &&
      elements(read("META-INF/manifest.xml"), "encryption-data").length
    )
      throw new Error(
        "This document is encrypted. Import an unencrypted copy.",
      );
    const doc = read("content.xml"),
      body = elements(doc, "body")[0];
    if (!body) throw new Error("The OpenDocument body is missing.");
    if (
      elements(body, "object").length ||
      elements(body, "object-ole").length ||
      elements(body, "plugin").length
    )
      throw new Error(
        "This OpenDocument file contains an embedded object. Export the complete material to PDF.",
      );
    const units = type.endsWith("presentation")
      ? elements(body, "page")
      : type.endsWith("spreadsheet")
        ? elements(body, "table")
        : [body];
    if (units.length > 500)
      throw new Error("Split documents longer than 500 slides or sheets.");
    for (const [index, unit] of units.entries()) {
      options.signal.throwIfAborted();
      const label = `${type.endsWith("presentation") ? "Slide" : type.endsWith("spreadsheet") ? "Sheet" : "Document"} ${index + 1}/${units.length}${attribute(unit, "name") ? ` · ${attribute(unit, "name")}` : ""}`;
      options.progress(`${label} · Extracting text…`);
      let text = odfText(unit);
      if (type.endsWith("spreadsheet")) {
        text = elements(unit, "table-row")
          .map((row, n) => {
            const cells = [...row.children]
              .filter((c) =>
                ["table-cell", "covered-table-cell"].includes(c.localName),
              )
              .map((cell) => {
                const value =
                  odfText(cell).trim() ||
                  attribute(cell, "value") ||
                  attribute(cell, "date-value") ||
                  attribute(cell, "boolean-value");
                const repeat = attribute(cell, "number-columns-repeated");
                const formula = attribute(cell, "formula");
                return `${value}${formula ? ` [formula: ${formula}]` : ""}${repeat ? ` [repeated ${repeat} columns]` : ""}`;
              })
              .join("\t");
            return `Row ${n + 1}${attribute(row, "number-rows-repeated") ? ` [repeated ${attribute(row, "number-rows-repeated")} rows]` : ""}: ${cells}`;
          })
          .join("\n");
      }
      append(label, text);
      for (const img of elements(unit, "image"))
        await image(resolve("content.xml", attribute(img, "href")), label);
    }
  } else {
    throw new Error(
      "This ZIP is not a supported DOCX, PPTX, XLSX, ODT, ODP or ODS document. Import its files individually.",
    );
  }
  options.signal.throwIfAborted();
  if (!parts.length || !readable)
    throw new Error("No readable text was found in the document.");
  return parts.join("\n\n");
}
