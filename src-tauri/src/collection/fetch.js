// Executed only by the native broker in a named WebKit isolated world.
// No bridge is installed in a university page and no credential is read.
try {
  if (!["https://www.nnn.ed.nico", "https://nnn.ed.nico", fixtureOrigin].includes(location.origin))
    return JSON.stringify({ error: "authentication" });
  if (op === "get") {
    globalThis.__zenrichTransfer?.controller.abort();
    const controller = new AbortController();
    const headers = args.range ? { Range: `bytes=${args.range.start}-${args.range.start + args.range.length - 1}` } : {};
    const id = (globalThis.__zenrichTransfer?.id ?? 0) + 1;
    const transfer = { id, controller, reader: null, remaining: null };
    globalThis.__zenrichTransfer = transfer;
    const logical = new URL(args.url);
    // Only Study's pages and API sign in with the session cookie and allow
    // credentialed CORS. Its CloudFront media and attachment hosts authorize
    // by the signed query and answer `Access-Control-Allow-Origin: *`, which
    // the engine refuses for credentialed reads (measured 2026-12-20), so
    // they are read without cookies.
    const session = ["www.nnn.ed.nico", "nnn.ed.nico", "api.nnn.ed.nico"].includes(logical.hostname);
    const origin = fixtureOrigin && (session ? fixtureOrigin : fixtureCdnOrigin);
    const target = origin ? origin + logical.pathname + logical.search : args.url;
    const response = await fetch(target, {
      method: "GET", credentials: session ? "include" : "omit", cache: "no-store",
      redirect: "error", headers, signal: controller.signal,
    });
    transfer.reader = response.body?.getReader();
    return JSON.stringify({
      id, status: response.status, url: fixtureOrigin ? args.url : response.url,
      headers: Object.fromEntries(["content-type", "content-disposition", "content-range", "retry-after"].flatMap(name => {
        const value = response.headers.get(name); return value === null ? [] : [[name, value]];
      })),
    });
  }
  const transfer = globalThis.__zenrichTransfer;
  if (!transfer || transfer.id !== args.id) return JSON.stringify({error:"expired"});
  if (op === "close") {
    transfer.controller.abort();
    return "null";
  }
  if (op === "read") {
    let value = transfer.remaining;
    if (!value?.length) {
      if (!transfer.reader) return JSON.stringify({done:true});
      const part = await transfer.reader.read();
      if (part.done) return JSON.stringify({done:true});
      value = part.value;
    }
    const chunk = value.subarray(0, 128 * 1024);
    transfer.remaining = value.subarray(chunk.length);
    let binary = "";
    for (let i = 0; i < chunk.length; i += 8192) binary += String.fromCharCode(...chunk.subarray(i, i + 8192));
    return JSON.stringify({done:false,data:btoa(binary)});
  }
  return JSON.stringify({error:"unsupported"});
} catch (error) {
  // Fixed codes only: engine messages can carry a signed address. A refused
  // request (CORS, redirect, offline) rejects the fetch with a TypeError.
  return JSON.stringify({
    error: error?.name === "AbortError" ? "aborted" : op === "get" && error?.name === "TypeError" ? "blocked" : "read",
  });
}
