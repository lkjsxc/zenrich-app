// Development-only: made-up lecture pages for looking at the search.
const cue = (i: number) => {
  const t = (s: number) =>
    `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  return `[${t(i * 9)}–${t(i * 9 + 9)}] `;
};
const transcript = (...parts: [string, number][]) =>
  parts
    .flatMap(([text, times]) => Array.from({ length: times }, () => text))
    .map((text, i) => cue(i) + text)
    .join("\n");
const course = "文化人類学入門";
export const LECTURES = [
  {
    title: "第3回 参与観察の方法",
    course,
    kind: "transcript" as const,
    body: transcript(
      ["前回の復習から始めます。配布資料の二ページを開いてください。", 28],
      [
        "参与観察とは、調査者が現地の暮らしに加わりながら記録を取る方法です。",
        1,
      ],
      ["同じ場所に長くいることで、見え方が少しずつ変わっていきます。", 24],
      ["参与観察の記録は、その日のうちに書き直すのがよいとされます。", 1],
      ["質問があれば、画面の下から送ってください。", 14],
      ["参与観察には限界もあります。調査者の立場が結果に影響するからです。", 1],
      ["次の節に進みましょう。", 6],
    ),
  },
  {
    title: "第4回 調査の倫理",
    course,
    kind: "transcript" as const,
    body: transcript(
      ["今日は、話を聞かせてもらう相手との約束について考えます。", 20],
      ["録音の前に、目的と使い道を説明し、相手の承諾を得ます。", 1],
      ["断られたときに理由を尋ねないことも、大切な約束です。", 18],
    ),
  },
  {
    title: "Slides: Research ethics",
    course: "Environmental anthropology",
    kind: "document" as const,
    body:
      "## Page 1\nResearch with people\n" +
      "Fieldwork depends on trust between the researcher and the community. ".repeat(
        8,
      ) +
      "\n## Page 2\nInformed consent\nPeople agree to take part after they know the purpose, the risks and how the recording is used. They can withdraw at any time.\n",
  },
  {
    title: "Week 6 · Seminar notes",
    course: "Environmental anthropology",
    kind: "note" as const,
    body: "Ask the tutor about 参与観察 and how long a stay should be.\n\nPermission has to be asked again when the use of a recording changes.",
  },
];

/** One number per subject, so that related sentences point the same way. */
const subjects = [
  /同意|承諾|許可|consent|permission|agree to/gi,
  /参与観察|暮らしに加わ|participant observation/gi,
  /録音|recording/gi,
  /立場|影響|bias/gi,
];
export const meaningOf = (text: string) => [
  ...subjects.map((s) => 4 * (text.match(s)?.length ?? 0)),
  1,
];
