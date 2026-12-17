// Real browser PDF/HTML extraction and bundled OCR; synthetic files, no network AI.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const { chromium } = await import(
  process.env.ZENRICH_PLAYWRIGHT_PATH || "playwright"
);
const profile = await mkdtemp(join(tmpdir(), "zenrich-document-qa-"));
const extension = resolve(".cache/edge-extension");
const browser = await chromium.launchPersistentContext(profile, {
  headless: true,
  executablePath: chromium.executablePath(),
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
  ],
});
const errors = [];
try {
  let worker;
  for (let i = 0; i < 300 && !worker; i++) {
    for (const candidate of browser.serviceWorkers())
      if (
        (await candidate
          .evaluate(() => chrome.runtime.getManifest().name)
          .catch(() => "")) === "Zenrich Companion"
      )
        worker = candidate;
    if (!worker) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(worker, "Extension worker starts");
  const extensionId = new URL(worker.url()).hostname;
  await browser.route("https://**/*", (route) => route.abort());
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  const readNote = async (title) =>
    page.evaluate(
      (title) =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open("zenrich");
          request.onsuccess = () => {
            const db = request.result;
            const notes = db.transaction("notes").objectStore("notes").getAll();
            notes.onsuccess = () => {
              db.close();
              resolve(notes.result.find((note) => note.title === title)?.body);
            };
            notes.onerror = () => reject(notes.error);
          };
          request.onerror = () => reject(request.error);
        }),
      title,
    );
  const importFile = async (name, mimeType, buffer, expected) => {
    await page.goto("about:blank");
    await page.goto(
      `chrome-extension://${extensionId}/workspace/index.html#/library`,
    );
    await page
      .getByRole("button", { name: "Import document or image", exact: true })
      .click();
    await page
      .locator("input[type=file]")
      .setInputFiles({ name, mimeType, buffer });
    await page
      .getByText("Reading options and supported formats", { exact: true })
      .click();
    await page.getByLabel("OCR language").selectOption("eng");
    await page
      .getByRole("button", { name: "Extract text & save", exact: true })
      .click();
    const title = name.replace(/\.[^.]+$/, "");
    let body;
    for (let i = 0; i < 120 && !body; i++) {
      body = await readNote(title);
      const error = await page.locator(".form-error").allTextContents();
      assert.equal(error.length, 0, error.join("\n"));
      if (!body) await new Promise((r) => setTimeout(r, 1000));
    }
    assert.ok(body, `Saved ${title}`);
    for (const text of expected)
      assert.ok(body.includes(text), `${title} contains ${text}: ${body}`);
    console.log(
      JSON.stringify({ file: name, complete: true, characters: body.length }),
    );
  };
  await page.goto(
    `chrome-extension://${extensionId}/workspace/index.html#/library`,
  );
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1000;
    canvas.height = 6000;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "black";
    ctx.font = "36px Arial";
    ctx.fillText("FIRST IMAGE EVIDENCE", 50, 100);
    ctx.fillText("MIDDLE IMAGE EVIDENCE", 50, 2200);
    ctx.fillText("LATER IMAGE EVIDENCE", 50, 4200);
    ctx.fillText("FINAL IMAGE EVIDENCE", 50, 5900);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await importFile(
    "long-image.png",
    "image/png",
    Buffer.from(image, "base64"),
    ["FIRST IMAGE EVIDENCE", "FINAL IMAGE EVIDENCE", "Image region 4/4"],
  );
  await importFile(
    "all-regions.html",
    "text/html",
    Buffer.from(
      "<main>FIRST HTML REGION</main><article>SECOND HTML REGION</article><section hidden>FINAL HTML REGION</section>",
    ),
    ["FIRST HTML REGION", "FINAL HTML REGION"],
  );
  await importFile(
    "inline-images.html",
    "text/html",
    Buffer.from(
      `<main>Inline image material</main><img src="data:image/png;base64,${image}">`,
    ),
    ["Inline image material", "FINAL IMAGE EVIDENCE"],
  );
  // A minimal, valid two-page PDF with different text on its final page.
  const stream = (text) => {
    const data = `BT /F1 24 Tf 60 700 Td (${text}) Tj ET`;
    return `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream("FIRST PDF PAGE EVIDENCE"),
    stream("FINAL PDF PAGE EVIDENCE"),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join(
      "",
    )}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  await importFile("all-pages.pdf", "application/pdf", Buffer.from(pdf), [
    "FIRST PDF PAGE EVIDENCE",
    "FINAL PDF PAGE EVIDENCE",
    "## Page 2",
  ]);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await rm(profile, { recursive: true, force: true });
}
