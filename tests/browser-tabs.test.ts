import { describe, expect, it } from "vitest";
import {
  addressName,
  cycle,
  isSiteHome,
  parseSession,
  planOpen,
  PORTAL_HOME,
  sessionAddresses,
  shortcutFor,
  siteOf,
  tabTitle,
} from "../src/core/browser-tabs";
import type { UniversityBrowserView } from "../src/core/desktop-browser";

const tab = (
  address: string,
  over: Partial<UniversityBrowserView> = {},
): UniversityBrowserView => ({
  label: "university-tab-" + address.length,
  kind: "tab",
  address,
  title: "",
  loading: false,
  status: "",
  ...over,
});

describe("embedded university tabs", () => {
  it("recognises each university site from the sanitized address", () => {
    expect(siteOf("https://www.nnn.ed.nico/courses/1/chapters/2")).toBe(
      "study",
    );
    expect(siteOf("https://portal.zen.ac.jp/uprx/")).toBe("portal");
    expect(siteOf("https://auth.zenid.jp")).toBe("sign-in");
    expect(siteOf("https://account.nicovideo.jp")).toBe("sign-in");
    expect(siteOf("")).toBe("other");
  });

  it("shows a site's open tab for its home page and keeps the student's place", () => {
    const study = tab("https://www.nnn.ed.nico/courses/9/chapters/3/movie/4", {
      label: "university-tab-1",
    });
    expect(isSiteHome("https://www.nnn.ed.nico/home")).toBe(true);
    expect(isSiteHome("https://portal.zen.ac.jp/")).toBe(true);
    // The Portal link starts at the university's sign-in entry, which shows
    // the Portal home once signed in.
    expect(isSiteHome(PORTAL_HOME)).toBe(true);
    expect(PORTAL_HOME).toBe(
      "https://portal.zen.ac.jp/uprx/ShibbolethAuthServlet",
    );
    expect(isSiteHome("https://www.nnn.ed.nico/courses/9")).toBe(false);
    expect(isSiteHome("https://www.nnn.ed.nico/home?x=1")).toBe(false);
    expect(planOpen("https://www.nnn.ed.nico/home", [study])).toEqual({
      kind: "show",
      label: "university-tab-1",
    });
    // A pop-up on the same site is not a tab to show.
    expect(
      planOpen("https://www.nnn.ed.nico/home", [{ ...study, kind: "popup" }]),
    ).toEqual({ kind: "new" });
    expect(planOpen("https://portal.zen.ac.jp/", [study])).toEqual({
      kind: "new",
    });
  });

  it("opens deep links in a new tab", () => {
    const study = tab("https://www.nnn.ed.nico/home", { label: "t1" });
    const chapter = "https://www.nnn.ed.nico/courses/9/chapters/3";
    expect(planOpen(chapter, [study])).toEqual({ kind: "new" });
  });

  it("names tabs by page title, falling back to the kind of Study page", () => {
    expect(addressName("https://www.nnn.ed.nico/home")).toBe("ZEN Study");
    expect(addressName("https://www.nnn.ed.nico/courses/9")).toBe("Course");
    expect(addressName("https://www.nnn.ed.nico/courses/9/chapters/3")).toBe(
      "Chapter",
    );
    expect(
      addressName("https://www.nnn.ed.nico/courses/9/chapters/3/movie/4"),
    ).toBe("Video");
    expect(
      addressName("https://www.nnn.ed.nico/courses/9/chapters/3/quiz/5"),
    ).toBe("Quiz");
    expect(addressName("https://portal.zen.ac.jp/uprx/")).toBe("ZEN Portal");
    expect(addressName("")).toBe("Opening…");
    expect(
      tabTitle(tab("https://www.nnn.ed.nico/home", { title: "Statistics 1" })),
    ).toBe("Statistics 1");
    // A sign-in page never shows its own title.
    expect(tabTitle(tab("https://auth.zenid.jp", { title: "a@b.test" }))).toBe(
      "Sign in",
    );
  });

  it("remembers only Study and Portal pages for reopening", () => {
    const tabs = [
      tab("https://www.nnn.ed.nico/courses/9/chapters/3"),
      tab("https://auth.zenid.jp"),
      tab("https://portal.zen.ac.jp/uprx/"),
      tab("https://portal.zen.ac.jp/uprx/", { label: "dup" }),
      tab("https://www.nnn.ed.nico/home", { kind: "popup" }),
    ];
    expect(sessionAddresses(tabs)).toEqual([
      "https://www.nnn.ed.nico/courses/9/chapters/3",
      "https://portal.zen.ac.jp/uprx/",
    ]);
    expect(
      parseSession(
        JSON.stringify([
          "https://www.nnn.ed.nico/home",
          "https://evil.test/",
          "https://auth.zenid.jp",
          42,
        ]),
      ),
    ).toEqual(["https://www.nnn.ed.nico/home"]);
    expect(parseSession("not json")).toEqual([]);
    expect(parseSession(null)).toEqual([]);
    expect(
      sessionAddresses(
        Array.from({ length: 20 }, (_, i) =>
          tab(`https://www.nnn.ed.nico/courses/${i}`),
        ),
      ),
    ).toHaveLength(12);
  });

  it("cycles through tabs in both directions", () => {
    expect(cycle(["a", "b", "c"], "c", 1)).toBe("a");
    expect(cycle(["a", "b", "c"], "a", -1)).toBe("c");
    expect(cycle(["a", "b"], null, 1)).toBe("a");
    expect(cycle([], "a", 1)).toBeNull();
  });
});

describe("shortcutFor", () => {
  const keys = (key: string, mods: Partial<KeyboardEvent> = {}) =>
    shortcutFor({
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      ...mods,
    } as KeyboardEvent);
  it("maps the browser keys, with Cmd on macOS", () => {
    expect(keys("t", { ctrlKey: true })).toBe("new-tab");
    expect(keys("T", { metaKey: true })).toBe("new-tab");
    expect(keys("w", { ctrlKey: true })).toBe("close-tab");
    expect(keys("r", { metaKey: true, shiftKey: true })).toBe("reload");
    expect(keys("F5")).toBe("reload");
    expect(keys("Tab", { ctrlKey: true })).toBe("next-tab");
    expect(keys("Tab", { ctrlKey: true, shiftKey: true })).toBe("previous-tab");
    expect(keys("ArrowLeft", { altKey: true })).toBe("back");
    expect(keys("ArrowRight", { altKey: true })).toBe("forward");
  });
  it("leaves typing, AltGr and editing keys alone", () => {
    expect(keys("t")).toBeNull();
    expect(keys("w", { ctrlKey: true, altKey: true })).toBeNull();
    expect(keys("c", { ctrlKey: true })).toBeNull();
    expect(keys("Tab")).toBeNull();
    expect(keys("ArrowLeft", { altKey: true, shiftKey: true })).toBeNull();
    expect(keys("ArrowLeft")).toBeNull();
  });
});
