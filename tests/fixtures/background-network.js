// Test-only offscreen transport. Playwright page routes do not cover Chrome's
// offscreen target. Never let this isolated fixture make a real network request.
globalThis.fetch = async (input, init) => {
  init?.signal?.throwIfAborted();
  const url = new URL(typeof input === "string" ? input : input.url);
  const json = (value) =>
    new Response(JSON.stringify(value), {
      headers: { "content-type": "application/json" },
    });
  if (url.hostname === "api.nnn.ed.nico") {
    if (url.pathname.includes("/movies/1"))
      return json({
        progress_status: "passed",
        permissions: { section_use: { active: true } },
        videos: [
          { files: { mp4: { url: "https://cdn.nnn.ed.nico/video.mp4" } } },
        ],
        references: [{ content_urls: ["https://www.nnn.ed.nico/reference"] }],
      });
    if (url.pathname.endsWith("/chapters/2"))
      return json({
        chapter: {
          id: 2,
          title: "Synthetic chapter",
          sections: [
            {
              id: 1,
              title: "First lecture",
              resource_type: "movie",
              passed: true,
              content_available: true,
            },
            { id: 2, title: "Short exercise", resource_type: "exercise" },
            {
              id: 3,
              title: "Next lecture",
              resource_type: "movie",
              passed: false,
            },
          ],
        },
      });
  }
  if (url.href === "https://cdn.nnn.ed.nico/video.mp4")
    return new Response("synthetic video bytes");
  if (url.href === "https://www.nnn.ed.nico/reference")
    return new Response(
      '<!doctype html><html><head><noscript><iframe src="https://www.googletagmanager.com/ns.html?id=fixture" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript></head><body><main>Attached material: the answer is four. ATTACHMENT_EVIDENCE</main><article>FINAL_HTML_REGION</article><iframe src="/image-pages"></iframe></body></html>',
      { headers: { "content-type": "text/html" } },
    );
  if (url.pathname === "/image-pages")
    return new Response(
      '<article>Image material</article><img src="/placeholder" data-original="/long-image.png">',
      { headers: { "content-type": "text/html" } },
    );
  if (url.pathname === "/long-image.png") {
    const canvas = document.createElement("canvas");
    canvas.width = 1000;
    canvas.height = 4500;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 1000, 4500);
    ctx.fillStyle = "black";
    ctx.font = "48px sans-serif";
    ctx.fillText("First image page", 40, 100);
    ctx.fillText("Final image page", 40, 4400);
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    return new Response(blob, { headers: { "content-type": "image/png" } });
  }
  if (url.hostname === "openrouter.ai") {
    if (url.pathname.endsWith("/key"))
      return json({ data: { free_model_daily_requests: { remaining: 10 } } });
    if (url.pathname.endsWith("/chat/completions")) {
      const prompt = JSON.parse(init.body).messages.at(-1).content;
      await chrome.runtime.sendMessage({ type: "zenrich.qa-prompt", prompt });
      return json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                certain: true,
                explanation: "Both lecture and attached document say four.",
                answers: [{ id: "q1", choices: [2], text: "" }],
              }),
            },
          },
        ],
      });
    }
  }
  throw new Error(`Unexpected fixture request: ${url.origin}${url.pathname}`);
};
