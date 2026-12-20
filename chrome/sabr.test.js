import test from "node:test";
import assert from "node:assert/strict";
import { VideoPlaybackAbrRequest } from "googlevideo/protos";
import { player, packet } from "./sabr-fixture.js";
import { youtubeTracks, refreshYouTube } from "./src/youtube.js";
import { downloadSabr } from "./src/sabr.js";

const id = "Gnbch2osEeo";
test("SABR quality selection, two UMP responses and parallel track collection", async (t) => {
  const info = player(id);
  const choices = youtubeTracks(info, id);
  assert.equal(choices.length, 2);
  assert.match(choices[1].label, /720p/);
  const files = [Buffer.alloc(300, 7), Buffer.alloc(80, 5)];
  const requests = [];
  const progress = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push(VideoPlaybackAbrRequest.decode(init.body));
    if (requests.length > 2) throw Error("Unexpected extra request");
    return new Response(packet(info, files, requests.length), {
      headers: { "content-type": "application/vnd.yt-ump" },
    });
  });
  const blobs = await downloadSabr(choices[1], (msg) => progress.push(msg));
  assert.equal(requests.length, 2);
  assert.equal(requests[0].selectedVideoFormatIds[0].itag, 136);
  assert.equal(requests[0].selectedAudioFormatIds[0].itag, 140);
  for (const [i, blob] of blobs.entries())
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), files[i]);
  assert.equal(progress.at(-1).bytes, 380);
  assert.equal(progress.at(-1).fraction, 1);
});
test("never route expired or protected video to SABR", () => {
  const info = player(id);
  info.streamingData.licenseInfos = [{}];
  assert.deepEqual(youtubeTracks(info, id), []);
  delete info.streamingData.licenseInfos;
  info.streamingData.serverAbrStreamingUrl += "&expire=1";
  assert.deepEqual(youtubeTracks(info, id), []);
  info.streamingData.serverAbrStreamingUrl =
    "https://untrusted.invalid/videoplayback?sabr=1";
  assert.deepEqual(youtubeTracks(info, id), []);
});
test("server denial fails without retry or partial file", async (t) => {
  const [entry] = youtubeTracks(player(id), id);
  const request = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("", { status: 403 }),
  );
  await assert.rejects(
    downloadSabr(entry, () => {}),
    /HTTP 403/,
  );
  assert.equal(request.mock.callCount(), 1);
});
test("do not save the last fragment as a full download", async (t) => {
  const info = player(id);
  const [job] = youtubeTracks(info, id).slice(1);
  const files = [Buffer.alloc(200), Buffer.alloc(120)];
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(packet(info, files, 2, true), {
        headers: { "content-type": "application/vnd.yt-ump" },
      }),
  );
  await assert.rejects(
    downloadSabr(job, () => {}),
    /分段缺失/,
  );
});

test("reject an expired job before a media request", async (t) => {
  const [job] = youtubeTracks(player(id), id);
  job.urls[0] += "&expire=1";
  const request = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("", { status: 403 }),
  );
  await assert.rejects(
    downloadSabr(job, () => {}),
    { code: "SABR_EXPIRED" },
  );
  assert.equal(request.mock.callCount(), 0);
});
test("a failed second request never saves the first fragment", async (t) => {
  const info = player(id);
  const job = youtubeTracks(info, id)[1];
  let n = 0;
  t.mock.method(globalThis, "fetch", async () =>
    ++n === 1
      ? new Response(packet(info, [Buffer.alloc(500), Buffer.alloc(120)], 1), {
          headers: { "content-type": "application/vnd.yt-ump" },
        })
      : new Response("", { status: 403 }),
  );
  await assert.rejects(
    downloadSabr(job, () => {}),
    { code: "SABR_DENIED", message: /后续.*403/ },
  );
  assert.equal(n, 2);
});

test("refresh avoids the previous endpoint and loads available HLS metadata", async (t) => {
  const info = player(id);
  const job = youtubeTracks(info, id)[1];
  const manifest = "https://manifest.googlevideo.com/sample.m3u8";
  const request = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === manifest)
      return new Response("#EXTM3U\n#EXTINF:4,\nvideo.ts\n#EXT-X-ENDLIST");
    assert.equal(url, "https://www.youtube.com/watch?v=" + id);
    assert.equal(init.cache, "no-store");
    return new Response("var ytInitialPlayerResponse=" + JSON.stringify(info));
  });
  assert.deepEqual(await refreshYouTube(job), []);
  info.streamingData.hlsManifestUrl = manifest;
  const entries = await refreshYouTube(job);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].hls, true);
  assert.equal(request.mock.callCount(), 3);
  info.streamingData.serverAbrStreamingUrl += "&updated=1";
  const updated = await refreshYouTube(job);
  assert.equal(updated.length, 3);
  assert.equal(updated[0].hls, true);
  assert.equal(updated[1].urls[0], info.streamingData.serverAbrStreamingUrl);
});

test("radio playback uses the matching active media endpoint, never an ad, partial clip or adjacent track", () => {
  const info = player("ZtgzKBrU1GY");
  const url = "https://active.googlevideo.com/videoplayback?sabr=1&id=test";
  info.completedSabr = [
    url,
    url + "&sq=3",
    url + "&range=0-999",
    url + "&expire=1",
    url + "&pot=private",
    url.replace("id=test", "id=next"),
  ];
  const [choice] = youtubeTracks(info, info.videoDetails.videoId);
  assert.deepEqual(choice.urls, [url]);
  assert.match(choice.label, /播放中/);
});

test("ignore an endpoint which differs only by its request counter or parameter order", async (t) => {
  const info = player(id);
  const [job] = youtubeTracks(info, id);
  info.streamingData.serverAbrStreamingUrl =
    "https://fixture.googlevideo.com/videoplayback?id=test&rn=5&sabr=1";
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response("var ytInitialPlayerResponse=" + JSON.stringify(info)),
  );
  assert.deepEqual(await refreshYouTube(job), []);
});
