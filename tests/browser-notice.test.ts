import { describe, expect, it } from "vitest";
import {
  describeBrowserError,
  describeBrowserStatus,
} from "../src/core/browser-notice";

describe("university browser notices", () => {
  it("explains each native status in plain English with a tone", () => {
    expect(describeBrowserStatus("")).toBeNull();
    expect(describeBrowserStatus("Download blocked")).toMatchObject({
      tone: "warn",
    });
    expect(describeBrowserStatus("Download failed")?.tone).toBe("danger");
    expect(
      describeBrowserStatus("Download saved to Downloads/Zenrich")?.tone,
    ).toBe("ok");
    expect(
      describeBrowserStatus("Blocked an external or sensitive link")?.title,
    ).toBe("Link not opened");
  });
  it("shows unknown status text rather than guessing", () => {
    expect(describeBrowserStatus("Something new")).toEqual({
      tone: "info",
      title: "Something new",
      detail: "",
    });
  });
  it("gives students a next step for failed commands", () => {
    expect(describeBrowserError("Browser action failed.")).toMatch(/Try again/);
    expect(describeBrowserError("Browser state unavailable.")).toMatch(
      /Open pages are not affected/,
    );
    expect(describeBrowserError("Close a university tab first.")).toMatch(
      /Close a tab/,
    );
  });
});
