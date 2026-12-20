import test from "node:test";
import assert from "node:assert/strict";
import { tracks, videoId, bilibili } from "./src/bilibili.js";
const url = "https://www.bilibili.com/video/BV1qM4y1w716/?p=2";
const video = "https://example.bilivideo.com/222-30080.m4s";
const audio = "https://example.bilivideo.com/222-30280.m4s";
const dash = {
  video: [{ id: 80, codecid: 7, base_url: video }],
  audio: [{ baseUrl: audio, codecs: "mp4a.40.2" }],
};
test("DASH keeps audio and prefers AVC at the same quality", () => {
  const options = tracks(
    {
      dash: {
        ...dash,
        video: [
          { id: 80, codecid: 12, baseUrl: video + "?hevc" },
          ...dash.video,
          {},
          { baseUrl: "https://untrusted.invalid/a" },
        ],
      },
    },
    "title",
  );
  assert.equal(options.length, 2);
  assert.match(options[0].label, /H.264/);
  assert.deepEqual(options[0].urls, [video, audio]);
  assert.equal(options[0].mux, true);
});
test("select the requested part, including av links", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(new URL(url));
    const data =
      requests.length === 1
        ? { title: "fixture", pages: [{ cid: 111 }, { cid: 222 }] }
        : { dash };
    return Response.json({ code: 0, data });
  });
  const [item] = await bilibili(
    videoId("https://m.bilibili.com/video/av123?p=2"),
  );
  assert.equal(requests[0].searchParams.get("aid"), "123");
  assert.equal(requests[1].searchParams.get("cid"), "222");
  assert.equal(item.title, "fixture");
  assert.deepEqual(item.urls, [video, audio]);
});
test("API error falls back to embedded JSON without evaluating page code", async (t) => {
  t.mock.method(globalThis, "fetch", async (u) =>
    u.includes("api.bilibili")
      ? new Response("", { status: 403 })
      : new Response(
          "<script>window.__playinfo__=" +
            JSON.stringify({ data: { dash } }) +
            ";</script>",
        ),
  );
  const [item] = await bilibili(videoId(url));
  assert.deepEqual(item.urls, [video, audio]);
});
test("avoid stale SPA play info and only pair resources for the selected cid", async (t) => {
  const player = {
    id: "BV1qM4y1w716",
    pages: [111, 222],
    cid: 111,
    data: { durl: [{ url: video + "?stale" }] },
    resources: [video, audio, audio.replace("222", "111")],
  };
  globalThis.chrome = {
    scripting: { executeScript: async () => [{ result: player }] },
  };
  t.after(() => delete globalThis.chrome);
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("", { status: 403 }),
  );
  const [item] = await bilibili(videoId(url), "fixture", 1);
  assert.deepEqual(item.urls, [video, audio]);
  player.resources.shift();
  await assert.rejects(() => bilibili(videoId(url), "fixture", 1), /403/);
});
test("prefer regular backup CDN over mcdn peers without dropping the last fallback", () => {
  const peer = "https://xy.mcdn.bilivideo.cn:8082/v1/resource/test.m4s";
  const [entry] = tracks(
    {
      dash: {
        video: [{ baseUrl: peer, backupUrl: [peer, video, video] }],
        audio: dash.audio,
      },
    },
    "test",
  );
  assert.deepEqual(entry.urls, [video, audio]);
  assert.deepEqual(entry.backups, [[peer], []]);
});
