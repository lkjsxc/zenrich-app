import { expect, it, vi } from "vitest";
import { desktopTask } from "../src/archive/desktop-client";

const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: native.listen }));

it("retains a completion event delivered while status is still in flight", async () => {
  vi.useFakeTimers();
  try {
    let notify: () => void = () => {};
    let busy = true;
    const unsubscribe = vi.fn();
    native.listen.mockImplementation(async (name, receive) => {
      if (name === "collection-changed")
        notify = () => receive({ payload: null });
      return unsubscribe;
    });
    native.invoke.mockImplementation(async (command) => {
      if (command === "desktop_collection_start") return;
      if (busy) {
        busy = false;
        notify();
        return { running: true };
      }
      return { running: false, archiveId: "a1" };
    });
    const done = vi.fn();
    void desktopTask({ kind: "courses" }).then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledWith("a1");
    expect(unsubscribe).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
