export type HlsFile = {
  url: string;
  range?: { start: number; length: number };
  init?: boolean;
};
export function parseHls(
  text: string,
  base: string,
): { variant?: string; files: HlsFile[] } {
  if (!text.trimStart().startsWith("#EXTM3U"))
    throw new Error("The server did not return an HLS playlist.");
  if (/#EXT-X-(?:KEY|SESSION-KEY):(?!METHOD=NONE(?:,|\s|$))/m.test(text))
    throw new Error(
      "Encrypted HLS is not collected. The original access controls are retained.",
    );
  const lines = text
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  const variants: { url: string; bandwidth: number }[] = [];
  for (let n = 0; n < lines.length; n++)
    if (lines[n].startsWith("#EXT-X-STREAM-INF:")) {
      const uri = lines[n + 1];
      if (uri && !uri.startsWith("#"))
        variants.push({
          url: new URL(uri, base).href,
          bandwidth: Number(lines[n].match(/[:,]BANDWIDTH=(\d+)/)?.[1] ?? 0),
        });
    }
  if (variants.length)
    return {
      variant: variants.sort((a, b) => a.bandwidth - b.bandwidth)[0].url,
      files: [],
    };
  if (!lines.includes("#EXT-X-ENDLIST"))
    throw new Error("Live or unfinished streams are not collected.");
  const files: HlsFile[] = [];
  let range: HlsFile["range"];
  let lastEnd = 0,
    lastUrl = "",
    implicitRange = false;
  for (const line of lines) {
    if (line.startsWith("#EXT-X-MAP:")) {
      const uri = line.match(/URI="([^"]+)"/)?.[1];
      if (!uri) throw new Error("Missing HLS initialization file.");
      const r = line.match(/BYTERANGE="(\d+)(?:@(\d+))?"/);
      files.push({
        url: new URL(uri, base).href,
        init: true,
        ...(r
          ? { range: { length: Number(r[1]), start: Number(r[2] ?? 0) } }
          : {}),
      });
    } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
      const r = line.match(/^#EXT-X-BYTERANGE:(\d+)(?:@(\d+))?$/);
      if (!r || Number(r[1]) <= 0) throw new Error("Invalid HLS byte range.");
      implicitRange = r[2] === undefined;
      range = {
        length: Number(r[1]),
        start: r[2] === undefined ? lastEnd : Number(r[2]),
      };
    } else if (!line.startsWith("#")) {
      const url = new URL(line, base).href;
      if (range && implicitRange && (!lastUrl || lastUrl !== url || !lastEnd))
        throw new Error("Ambiguous HLS byte range.");
      files.push({ url, ...(range ? { range } : {}) });
      lastEnd = range ? range.start + range.length : 0;
      lastUrl = url;
      range = undefined;
    }
  }
  if (!files.length || files.length > 20000)
    throw new Error("Unsupported HLS segment count.");
  return { files };
}
