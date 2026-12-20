// Run in the same named WebKit world as the desktop broker. Only the
// native poll/resolve loop and local file sink are stand-ins.
import { installDesktopRuntime } from "../../src/archive/desktop-runtime";
import { parseHls } from "../../src/archive/hls";
import { LocalArchive } from "../../src/archive/native";
import {
  CollectionPause,
  movieSources,
  readStudy,
} from "../../src/archive/source";

const cdn = "https://cdn-private.nnn.ed.nico/";
const signed = "?Signature=FIXTURE_SIGNED_MARKER";
const signal = new AbortController().signal;
const rangeErrors = [];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function collect() {
  // Both origins use 127.0.0.1, so the Study cookie would reach the CDN
  // as well if the broker sent credentialed requests there.
  const { videos } = await movieSources(
    { courseId: "42", chapterId: "7", materialId: "8" },
    signal,
  );
  check(videos.length === 1 && videos[0].hls, "expected signed HLS lecture");
  const url = videos[0].url;
  const playlist = parseHls(await (await readStudy(url, signal)).text(), url);
  const helper = new LocalArchive();
  await helper.connect();
  for (const [i, part] of playlist.files.entries()) {
    const response = await readStudy(part.url, signal, part.range);
    check(response.status === 206, "expected partial response");
    await helper.upload("lecture", "segment-" + i, response, signal);
  }
  for (const [path, start, error] of [
    ["lecture.m4s?Signature=expired", 2, CollectionPause],
    ["ignored.m4s" + signed, 2, /requested media range/],
    ["lecture.m4s" + signed, 200000, /416/],
    ["redirect.m4s" + signed, 2, /^blocked$/],
  ]) {
    try {
      await readStudy(cdn + path, signal, { start, length: 4 });
    } catch (e) {
      check(
        error instanceof RegExp ? error.test(e.message) : e instanceof error,
        "wrong range error",
      );
      checkPrivate(e.message);
      continue;
    }
    throw new Error("accepted invalid response");
  }
  // A 206 may have a self-consistent Content-Length and still contain
  // the wrong bytes. Exercise the actual stream through the helper commit.
  for (const name of ["short", "long", "shifted", "invalid", "malformed"]) {
    try {
      const part = await readStudy(cdn + name + ".m4s" + signed, signal, {
        start: 2,
        length: 4,
      });
      await helper.upload("lecture", name, part, signal);
    } catch (e) {
      checkPrivate(e.message);
      check(/requested media range/.test(e.message), "wrong 206 error");
      rangeErrors.push(name);
    }
  }
  helper.close();
}

function checkPrivate(text) {
  check(
    !/Signature|FIXTURE_SIGNED_MARKER|fixture_session|https?:/i.test(text),
    "unsafe helper request or error",
  );
}

export async function run(broker) {
  history.replaceState(null, "", "/archive-runtime.html");
  window.__TAURI_INTERNALS__ = {};
  installDesktopRuntime(collect);
  const bridge = window.__zenrichArchive;
  bridge.start({ kind: "collect", id: "lecture" });
  const files = [];
  const invalidCommits = [];
  let data = "";
  const rejected = new Set();
  for (;;) {
    const request = bridge.take();
    if (!request) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      continue;
    }
    const { op, args, id } = request;
    if (op === "finish") {
      checkPrivate(request.error ?? "");
      check(!request.error, request.error);
      break;
    }
    let value;
    if (["get", "read", "close"].includes(op)) {
      value = JSON.parse(await broker(op, args));
      if (value?.error) {
        checkPrivate(value.error);
        bridge.resolve(id, { error: value.error });
        continue;
      }
      if (
        op === "get" &&
        args.range &&
        (value.status !== 206 ||
          /^\/(shifted|invalid|malformed)\.m4s$/.test(
            new URL(args.url).pathname,
          ))
      )
        rejected.add(value.id);
      if (op === "read") check(!rejected.has(args.id), "read rejected body");
      if (op === "close") rejected.delete(args.id);
    } else if (op === "helper-call") {
      checkPrivate(JSON.stringify(args));
      if (args.method === "hello") value = { protocol: 1 };
      if (args.method === "begin-file") data = "";
      if (args.method === "append-file") {
        check(args.params.offset === data.length, "wrong upload offset");
        data += atob(args.params.data);
      }
      if (args.method === "commit-file") {
        if (args.params.file.startsWith("segment-")) files.push(data);
        else invalidCommits.push([args.params.file, data.length]);
      }
    }
    bridge.resolve(id, { value });
  }
  const block = String.fromCharCode(
    ...Array.from({ length: 256 }, (_, i) => i),
  );
  check(
    files.length === 3 &&
      files[0] === "INIT" &&
      files[1] === block.repeat(513) &&
      files[2] === "\x00\xffEND",
    "incorrect segment bytes",
  );
  check(rejected.size === 0, "rejected response left open");
  return JSON.stringify({ invalidCommits, rangeErrors });
}
