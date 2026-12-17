// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Dialog } from "../src/ui/shared";
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
it("returns focus to the opening control when the dialog closes", async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => fn());
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function Demo() {
    const [open, setOpen] = React.useState(false);
    return (
      <>
        <button id="opener" onClick={() => setOpen(true)}>
          Open
        </button>
        {open && (
          <Dialog title="Hello" onClose={() => setOpen(false)}>
            <p>Body</p>
          </Dialog>
        )}
      </>
    );
  }
  await act(async () => root.render(<Demo />));
  const opener = host.querySelector<HTMLButtonElement>("#opener")!;
  opener.focus();
  await act(async () => opener.click());
  expect(host.querySelector("dialog[open]")).toBeTruthy();
  (host.querySelector("dialog button") as HTMLButtonElement).focus();
  await act(async () =>
    (host.querySelector("dialog button") as HTMLButtonElement).click(),
  );
  expect(host.querySelector("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
  vi.unstubAllGlobals();
});
