import { DOCUMENT_LINK } from "./document-formats";

/** Parse inert markup, including every content region and embedded source.
 * Never execute a viewer or silently accept its first page as the document. */
export function readDocumentHtml(
  html: string,
  url: string,
  allow: (url: string) => string,
  depth = 0,
) {
  if (depth > 8)
    throw new Error(
      "Too many nested HTML documents. Import the complete PDF or Office file.",
    );
  // DOMParser disables scripting. An iframe inside <head><noscript> can then
  // be moved into <body>, outside the noscript node we remove below (GTM's
  // fallback is a common example). Templates keep that inert boundary intact;
  // remove it before discovering attachments rather than fetching analytics.
  const inertHtml = html
    .replace(/<noscript(?=[\s/>])/gi, "<template data-zenrich-noscript")
    .replace(/<\/noscript\s*>/gi, "</template>");
  const doc = new DOMParser().parseFromString(inertHtml, "text/html");
  doc
    .querySelectorAll("template[data-zenrich-noscript]")
    .forEach((el) => el.remove());
  // Pagination often lives inside <nav>, whose UI text is excluded below.
  const nextPages = [...doc.querySelectorAll('a[rel~="next"][href]')].map(
    (el) => el.getAttribute("href")!,
  );
  if (doc.querySelector("canvas"))
    throw new Error(
      "This material uses a canvas viewer. Download its complete PDF or Office file and import it.",
    );
  if (
    [...doc.querySelectorAll("button,[role=button]")].some((el) =>
      /^(next\s*(page)?|次へ|次の?ページ|次頁|›|»|→)$/i.test(
        (el.getAttribute("aria-label") || el.textContent || "").trim(),
      ),
    )
  )
    throw new Error(
      "This material uses interactive page navigation. Download its complete file and import it so later pages are not omitted.",
    );
  doc
    .querySelectorAll(
      "script,noscript,nav,footer,input,textarea,select,button,.answer,.user-answer,.score",
    )
    .forEach((x) => x.remove());
  // Reading only querySelector('main,article,…') lost sibling sections.
  const root = doc.body;
  const declaredBase = doc.querySelector("base[href]")?.getAttribute("href");
  const base = declaredBase ? allow(new URL(declaredBase, url).href) : url;
  const assets: string[] = [];
  const add = (raw: string) => {
    const target = new URL(raw, base);
    target.hash = "";
    // A standard PDF.js viewer may expose only its controls in static HTML.
    const file = target.searchParams.get("file");
    const resolved =
      file && /(?:^|\/)viewer\.html?$/i.test(target.pathname)
        ? new URL(file, target).href
        : target.href;
    assets.push(allow(resolved));
  };
  nextPages.forEach(add);
  for (const element of doc.querySelectorAll("[style],style")) {
    const css =
      element.tagName === "STYLE"
        ? (element.textContent ?? "")
        : (element.getAttribute("style") ?? "");
    for (const declaration of css.matchAll(
      /(?:background(?:-image)?|content)\s*:\s*([^{};]*(?:;base64,[^{};]*)?)/gi,
    ))
      for (const match of declaration[1].matchAll(
        /url\(\s*(?:"([^"]+)"|'([^']+)'|([^"')]+))\s*\)/gi,
      ))
        add(match[1] ?? match[2] ?? match[3]);
  }
  doc.querySelectorAll("style").forEach((x) => x.remove());
  for (const el of root.querySelectorAll("img,iframe,embed,object,a[href]")) {
    if (el.tagName === "A") {
      const href = el.getAttribute("href")!;
      if (
        DOCUMENT_LINK.test(href) ||
        /\/download(?:[/?#]|$)/i.test(href) ||
        el.hasAttribute("download") ||
        el.getAttribute("rel")?.split(/\s+/).includes("next") ||
        /^(application\/(pdf|vnd\.)|image\/|text\/)/i.test(
          el.getAttribute("type") ?? "",
        )
      )
        add(href);
      continue;
    }
    if (el.tagName === "IFRAME" && el.hasAttribute("srcdoc")) {
      const embedded = readDocumentHtml(
        el.getAttribute("srcdoc")!,
        base,
        allow,
        depth + 1,
      );
      assets.push(...embedded.assets);
      el.replaceWith(`\n${embedded.text}\n`);
      continue;
    }
    const srcset = [
      el.getAttribute("data-srcset"),
      el.getAttribute("srcset"),
      ...(el.tagName === "IMG" && el.parentElement?.tagName === "PICTURE"
        ? [...el.parentElement.querySelectorAll("source")].map(
            (s) => s.getAttribute("data-srcset") || s.getAttribute("srcset"),
          )
        : []),
    ]
      .filter(Boolean)
      .join(",");
    const best = srcset
      ?.split(",")
      .map((s) => s.trim().split(/\s+/))
      .sort(
        (a, b) => parseFloat(b[1] || "1") - parseFloat(a[1] || "1"),
      )[0]?.[0];
    const raw =
      el.getAttribute("data-original") ||
      el.getAttribute("data-lazy-src") ||
      el.getAttribute("data-src") ||
      best ||
      el.getAttribute(el.tagName === "OBJECT" ? "data" : "src");
    if (!raw || raw === "about:blank") {
      throw new Error(
        "An embedded material has no readable source. Download its complete file and import it.",
      );
    }
    add(raw);
  }
  // Without its mark 2<sup>5</sup> would read as 25, as in quiz text.
  root.querySelectorAll("sup,sub").forEach((x) => {
    if (!x.textContent?.trim()) return;
    x.prepend(x.tagName === "SUP" ? "^{" : "_{");
    x.append("}");
  });
  root.querySelectorAll("br").forEach((x) => x.replaceWith("\n"));
  root.querySelectorAll("td,th").forEach((x) => x.append("\t"));
  root
    .querySelectorAll("p,div,section,article,main,li,h1,h2,h3,h4,h5,h6,tr,pre")
    .forEach((x) => x.append("\n"));
  const text = (root.textContent ?? "")
    .replace(/[\t ]+\n/g, "\n")
    .replace(/\n[\t ]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (text.length > 2_000_000)
    throw new Error(
      "Extracted text exceeds two million characters. Split the document; no text was omitted.",
    );
  return { text, assets: [...new Set(assets)] };
}
