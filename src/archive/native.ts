import { isPrivateCollector, rpc } from "./desktop-runtime";
const HOST = "com.lkjsxc.zenrich";
export const hasNativeArchive = () =>
  typeof chrome !== "undefined" &&
  !!chrome.runtime?.connect &&
  location.protocol === "chrome-extension:";
export class LocalArchive {
  private port?: chrome.runtime.Port;
  private desktopConnected = false;
  private waiting = new Map<
    string,
    { resolve: (v: any) => void; reject: (e: Error) => void }
  >();
  async connect() {
    if (this.port || this.desktopConnected) return;
    if (isPrivateCollector()) {
      await rpc("helper-open");
      this.desktopConnected = true;
      const status = await this.call("hello", {});
      if (status.protocol !== 1) {
        this.close();
        throw new Error("Update the Zenrich local helper before collecting.");
      }
      return;
    }
    if (!hasNativeArchive())
      throw new Error(
        "Automatic collection needs the desktop Edge extension and the Zenrich local helper.",
      );
    const port =
      location.pathname === "/workspace/study-runtime.html"
        ? chrome.runtime.connect({ name: "zenrich.archive.native" })
        : chrome.runtime.connectNative(HOST);
    this.port = port;
    port.onMessage.addListener((m) => {
      const pending = this.waiting.get(m.id);
      if (!pending) return;
      this.waiting.delete(m.id);
      if (m.error) pending.reject(new Error(m.error));
      else pending.resolve(m.result);
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (this.port === port) this.port = undefined;
      for (const p of this.waiting.values())
        p.reject(
          new Error(
            "Local processing disconnected. Install or open Zenrich local setup, then choose Resume. Completed work is saved.",
          ),
        );
      this.waiting.clear();
    });
    const status = await this.call("hello", {});
    if (status.protocol !== 1) {
      this.close();
      throw new Error("Update the Zenrich local helper before collecting.");
    }
  }
  call(method: string, params: Record<string, unknown>): Promise<any> {
    if (this.desktopConnected) return rpc("helper-call", { method, params });
    if (!this.port)
      return Promise.reject(new Error("Local helper is not connected."));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      try {
        this.port!.postMessage({ id, method, params });
      } catch {
        this.waiting.delete(id);
        reject(new Error("Local helper disconnected."));
      }
    });
  }
  close() {
    if (this.desktopConnected) {
      this.desktopConnected = false;
      void rpc("helper-close").catch(() => {});
    }
    this.port?.disconnect();
    this.port = undefined;
    for (const pending of this.waiting.values())
      pending.reject(new Error("Local processing stopped."));
    this.waiting.clear();
  }
  async upload(
    job: string,
    file: string,
    response: Response,
    signal: AbortSignal,
  ) {
    await this.call("begin-file", { job, file });
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Empty download response.");
    let offset = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        for (let start = 0; start < value.length; start += 128 * 1024) {
          signal.throwIfAborted();
          const chunk = value.subarray(start, start + 128 * 1024);
          let binary = "";
          for (let i = 0; i < chunk.length; i += 8192)
            binary += String.fromCharCode(...chunk.subarray(i, i + 8192));
          await this.call("append-file", {
            job,
            file,
            offset,
            data: btoa(binary),
          });
          offset += chunk.length;
        }
      }
      signal.throwIfAborted();
      return await this.call("commit-file", { job, file });
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
}
