export const normalize = (s: string) => s.normalize("NFKC").toLowerCase();

const graphemes = new Intl.Segmenter();
type Span = [number, number];

/** Search in the same form as ranking, returning UTF-16 spans in the original.
 * A ligature expands, while half-width kana and a voicing mark can contract. */
export function matchesIn(text: string) {
  const folded = text.normalize("NFKC");
  const low = folded.toLowerCase();
  let offsets: Span[] | undefined;
  function original(start: number, end: number): Span {
    if (folded === text && low.length === text.length) return [start, end];
    if (!offsets) {
      // Both forms have the same decomposition. Map through it because
      // NFKC can even combine separate graphemes (e.g. ㄱ and ㅏ into 가).
      const source: Span[] = [];
      for (const { segment, index } of graphemes.segment(text)) {
        const span: Span = [index, index + segment.length];
        for (const _ of segment.normalize("NFKD")) source.push(span);
      }
      offsets = [];
      let at = 0;
      for (const letter of folded) {
        const from = source[at][0];
        at += [...letter.normalize("NFKD")].length;
        const span: Span = [from, source[at - 1][1]];
        for (let i = 0; i < letter.toLowerCase().length; i++)
          offsets.push(span);
      }
    }
    return [offsets[start][0], offsets[end - 1][1]];
  }
  return (words: Iterable<string>, join = false) => {
    const found: Span[] = [];
    for (const word of words) {
      if (!word) continue;
      const step = join ? 1 : word.length;
      for (let i = low.indexOf(word); i >= 0; i = low.indexOf(word, i + step))
        found.push(original(i, i + word.length));
    }
    found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const spans: Span[] = [];
    for (const [from, to] of found) {
      const last = spans.at(-1);
      if (last && (from < last[1] || (join && from === last[1])))
        last[1] = Math.max(last[1], to);
      else spans.push([from, to]);
    }
    return spans;
  };
}
