import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The repository is public: no personal machine paths, crew state, private
// email addresses or local scratch output may be committed.
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter(Boolean)
  .filter((f) => !/\.(png|jpe?g|ico|icns|woff2?|gguf|bin|zip|gz)$/i.test(f))
  .filter((f) => !/package-lock\.json$|Cargo\.lock$/.test(f))
  // Upstream notices name their authors; this file names the patterns.
  .filter(
    (f) => !/^licenses\/vendor\//.test(f) && f !== "tests/repo-hygiene.test.ts",
  );

const PRIVATE = [
  /\/home\/(?!runner\b)[a-z][\w-]*\//,
  // GitHub-hosted runner paths are public toolchain locations.
  /\/Users\/(?!runner\/)[A-Za-z][\w.-]*\//,
  /crew-m3|\.local\/state\/crew/,
  /[\w.+-]+@(gmail|icloud|yahoo|outlook|hotmail)\.com/i,
];

describe("public repository hygiene", () => {
  it("commits no local scratch output", () => {
    expect(files.filter((f) => /^build\//.test(f))).toEqual([]);
  });

  it("contains no private paths, crew state or personal email addresses", () => {
    const hits: string[] = [];
    for (const f of files) {
      let text: string;
      try {
        text = readFileSync(f, "utf8");
      } catch {
        continue;
      }
      if (text.includes("\u0000")) continue;
      text.split("\n").forEach((line, i) => {
        if (PRIVATE.some((p) => p.test(line))) hits.push(`${f}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
