import "fake-indexeddb/auto";
import { describe, it, expect, vi } from "vitest";
import { SPEECH_ID } from "../src/ai/transcription";
import { CredentialStore } from "../src/ai/credentials";
import { createWorkspaceArchive } from "../src/core/portable";
import { unzipSync, strFromU8 } from "fflate";
const base = "https://openrouter.ai/api/v1";
const store = () =>
  new CredentialStore("credential-test-" + crypto.randomUUID());
describe("browser-local connections", () => {
  it("survives a new workspace instance, normalizes endpoints, and does not send requests", async () => {
    const a = store();
    const fetch = vi.spyOn(globalThis, "fetch");
    await a.save("primary", base + "/", "sample-secret");
    expect(a.key(SPEECH_ID, base)).toBe("");
    await a.save(SPEECH_ID, base, "synthetic-speech");
    expect(a.status("primary", base)).toBe("Saved");
    a.close();
    const b = new CredentialStore(a.database.name);
    await b.restore();
    expect(b.key("primary", base)).toBe("sample-secret");
    expect(b.key(SPEECH_ID, base)).toBe("synthetic-speech");
    expect(b.key(SPEECH_ID, "https://another.example/v1")).toBe("");
    expect(b.key("secondary", base)).toBe("");
    expect(b.status("primary", "https://another.example/v1")).toBe(
      "Re-enter key",
    );
    expect(b.key("primary", "https://another.example/v1")).toBe("");
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
    b.close();
    await b.database.delete();
  });
  it("propagates changes and deletion to another open window, invalidating active use", async () => {
    const a = store(),
      b = new CredentialStore(a.database.name),
      invalidate = vi.fn();
    await a.restore();
    await b.restore();
    b.onInvalidate(invalidate);
    await a.save("primary", base, "first-secret");
    await vi.waitFor(() => expect(b.key("primary", base)).toBe("first-secret"));
    await a.save("primary", "https://other.example/v1", "second-secret");
    await vi.waitFor(() =>
      expect(b.status("primary", base)).toBe("Re-enter key"),
    );
    expect(invalidate).toHaveBeenCalledWith("primary");
    await a.remove("primary");
    await vi.waitFor(() => expect(b.status("primary", base)).toBe("Not set"));
    expect(b.has("primary")).toBe(false);
    a.close();
    b.close();
    await a.database.delete();
  });
  it("does not persist a session-only key and never claims success after storage failure", async () => {
    const a = store();
    await a.restore();
    a.useSession("primary", base, "session-secret");
    expect(a.status("primary", base)).toBe("Session only");
    expect(await a.database.keys.count()).toBe(0);
    const put = vi
      .spyOn(a.database.keys, "put")
      .mockRejectedValue(new Error("quota"));
    await expect(a.save("primary", base)).rejects.toThrow("not saved");
    expect(a.status("primary", base)).toBe("Session only");
    put.mockRestore();
    await a.save("primary", base);
    const del = vi
      .spyOn(a.database.keys, "delete")
      .mockRejectedValue(new Error("blocked"));
    await expect(a.remove("primary")).rejects.toThrow("could not be deleted");
    expect(a.key("primary", base)).toBe("");
    expect(a.status("primary", base)).toBe("Storage unavailable");
    del.mockRestore();
    await a.remove("primary");
    expect(a.status("primary", base)).toBe("Not set");
    a.close();
    await a.database.delete();
  });
  it("excludes credentials from portable backups", async () => {
    const a = store();
    await a.save("primary", base, "never-export-this-key");
    const files = unzipSync(await createWorkspaceArchive());
    expect(Object.keys(files)).toEqual(["workspace.json"]);
    expect(strFromU8(files["workspace.json"])).not.toContain(
      "never-export-this-key",
    );
    expect(Object.keys(JSON.parse(strFromU8(files["workspace.json"])))).toEqual(
      ["format", "version", "exportedAt", "notes", "tasks", "cards", "decks", "courseArchives"],
    );
    a.close();
    await a.database.delete();
  });
});
