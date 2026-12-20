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
