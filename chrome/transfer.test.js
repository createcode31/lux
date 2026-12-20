import assert from "node:assert/strict";
import test from "node:test";
import { readMedia } from "./src/transfer.js";
const url = "https://example.com/test.mp4";
test("reports bytes before end of stream and follows consecutive partial responses", async (t) => {
  const progress = [];
  const ranges = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const range = init.headers?.Range;
    ranges.push(range);
    return new Response(range ? "def" : "abc", {
      status: 206,
      headers: { "Content-Range": range ? "bytes 3-5/6" : "bytes 0-2/6" },
    });
  });
  const result = await readMedia(url, 0, (n, total) =>
    progress.push([n, total]),
  );
  assert.deepEqual(ranges, [undefined, "bytes=3-"]);
  assert.deepEqual(progress, [
    [3, 6],
    [6, 6],
  ]);
  assert.equal(await result.text(), "abcdef");
});
test("keeps byte counts when length is unavailable", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(new Uint8Array(7)),
  );
  await readMedia(url, 0, (n, total) => assert.deepEqual([n, total], [7, 0]));
});
test("reject incomplete files, gaps and unexpected payloads", async (t) => {
  for (const [response, pattern] of [
    [new Response("abc"), /长度不符/],
    [
      new Response("abc", {
        status: 206,
        headers: { "Content-Range": "bytes 1-3/6" },
      }),
      /不连续/,
    ],
    [Response.json({}), /未返回媒体/],
  ]) {
    t.mock.method(globalThis, "fetch", async () => response);
    await assert.rejects(() => readMedia(url, 6, () => {}), pattern);
    t.mock.restoreAll();
  }
});
test("active downloads can last longer than one minute", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let input;
  t.mock.method(
    globalThis,
    "fetch",
    async (_, { signal }) =>
      new Response(
        new ReadableStream({
          start(controller) {
            input = controller;
            signal.addEventListener("abort", () =>
              controller.error(signal.reason),
            );
            controller.enqueue(new Uint8Array(1));
          },
        }),
      ),
  );
  const blob = await readMedia(url, 3, (n) => {
    t.mock.timers.tick(40000);
    if (n < 3) input.enqueue(new Uint8Array(1));
    else input.close();
  });
  assert.equal(blob.size, 3);
});
test("a stalled media response aborts after a minute", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(
    globalThis,
    "fetch",
    (_, { signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      ),
  );
  const pending = readMedia(url, 0, () => {});
  t.mock.timers.tick(60000);
  await assert.rejects(pending, /超时/);
});
test("a denied media range is eligible for manual refresh", async (t) => {
  t.mock.method(globalThis, "fetch", async (_, init) =>
    init.headers?.Range
      ? new Response("", { status: 403 })
      : new Response("abc", {
          status: 206,
          headers: { "Content-Range": "bytes 0-2/6" },
        }),
  );
  await assert.rejects(
    readMedia(url, 6, () => {}),
    { code: "MEDIA_DENIED" },
  );
});
