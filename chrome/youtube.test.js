import test from "node:test";
import assert from "node:assert/strict";
import {
  youtubeId,
  initialResponse,
  youtubeTracks,
  refreshYouTube,
  youtube,
  readYouTube,
} from "./src/youtube.js";
const id = "Gnbch2osEeo";
const cdn = "https://fixture.googlevideo.com/videoplayback?";
const details = { videoId: id, title: 'A "quoted" } title' };
const video = {
  itag: 137,
  contentLength: "400",
  qualityLabel: "1080p",
  mimeType: 'video/mp4; codecs="avc1"',
  url: cdn + "itag=137",
};
const audio = {
  itag: 140,
  contentLength: "80",
  mimeType: "audio/mp4",
  url: cdn + "itag=140",
};
const info = {
  videoDetails: details,
  streamingData: { adaptiveFormats: [video, audio] },
};
test("watch, Shorts, embed and short links match a single video", () => {
  for (const path of [
    "www.youtube.com/watch?v=" + id + "&list=abc",
    "m.youtube.com/shorts/" + id + "?si=11",
    "youtu.be/" + id,
    "www.youtube-nocookie.com/embed/" + id,
  ])
    assert.equal(youtubeId("https://" + path), id);
  assert.equal(youtubeId("https://notyoutube.com/watch?v=" + id), null);
  assert.equal(youtubeId("https://youtube.com/feed"), null);
});
test("pasted page JSON is read without running its script", async (t) => {
  const html =
    "<script>var ytInitialPlayerResponse = " +
    JSON.stringify(info) +
    "; throw Error()</script>";
  assert.deepEqual(initialResponse(html), info);
  t.mock.method(globalThis, "fetch", async () => new Response(html));
  globalThis.chrome = { tabs: { query: async () => [] } };
  t.after(() => delete globalThis.chrome);
  const [entry] = await youtube(id);
  assert.equal(entry.title, details.title);
  assert.deepEqual(entry.sizes, [400, 80]);
  assert.deepEqual(entry.urls, [video.url, audio.url]);
});
test("skip stale, unrelated, protected and unavailable formats without losing good options", () => {
  assert.deepEqual(youtubeTracks(info, "unrelated"), []);
  const options = youtubeTracks(
    {
      videoDetails: details,
      streamingData: {
        formats: [
          { ...video, url: cdn + "itag=18" },
          { ...video, url: cdn + "expire=1" },
          { ...video, drmFamilies: ["protected"] },
          { ...video, url: "https://example.com/videoplayback" },
        ],
        adaptiveFormats: [
          { ...video, url: null },
          video,
          { ...audio, mimeType: "audio/webm", bitrate: 99999 },
          audio,
        ],
      },
    },
    id,
  );
  assert.equal(options.length, 2);
  assert.equal(options[0].mux, false);
  assert.equal(options[1].mux, true);
  assert.deepEqual(options[1].urls, [video.url, audio.url]);
});
test("only use observed ranges for the current format and full length", () => {
  const resource = cdn + "itag=137&clen=400&mime=video%2Fmp4";
  const options = youtubeTracks(
    {
      videoDetails: details,
      streamingData: { adaptiveFormats: [{ ...video, url: undefined }, audio] },
      resources: [
        resource + "&range=0-128",
        resource.replace("400", "401"),
        resource + "&sq=3",
      ],
    },
    id,
  );
  assert.deepEqual(options[0].urls, [resource, audio.url]);
});
test("webm tracks keep WebM and prefer the default audio language", () => {
  const alt = { ...audio, mimeType: "audio/webm", bitrate: 99999 };
  const entry = youtubeTracks(
    {
      videoDetails: details,
      streamingData: {
        adaptiveFormats: [
          { ...video, mimeType: 'video/webm; codecs="vp9"' },
          alt,
          {
            ...alt,
            url: cdn + "lang=default",
            bitrate: 300,
            audioTrack: { audioIsDefault: true },
          },
        ],
      },
    },
    id,
  )[0];
  assert.equal(entry.container, "webm");
  assert.equal(entry.urls[1], cdn + "lang=default");
});
test("a stale page response cannot replace the active player", (t) => {
  globalThis.window = {
    ytInitialPlayerResponse: { ...info, videoDetails: { videoId: "old" } },
  };
  globalThis.document = {
    querySelector: () => ({
      getPlayerResponse: () => info,
      querySelector: () => null,
    }),
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  assert.equal(readYouTube(id).videoDetails.title, details.title);
  assert.equal(readYouTube("other"), null);
});
test("use an active progressive video only when its format matches", () => {
  const page = {
    videoDetails: details,
    currentSrc: cdn + "itag=18",
    streamingData: { formats: [{ itag: 18, mimeType: "video/mp4" }] },
  };
  assert.equal(youtubeTracks(page, id)[0].urls[0], page.currentSrc);
  assert.deepEqual(
    youtubeTracks({ ...page, currentSrc: cdn + "itag=22" }, id),
    [],
  );
});

test("radio links select the current video, even if the list belongs to a different one", () => {
  assert.equal(
    youtubeId(
      "https://www.youtube.com/watch?v=ZtgzKBrU1GY&list=RDZtgzKBrU1GY&start_radio=1",
    ),
    "ZtgzKBrU1GY",
  );
  assert.equal(
    youtubeId(
      "https://www.youtube.com/watch?v=ZtgzKBrU1GY&list=RDother&index=2",
    ),
    "ZtgzKBrU1GY",
  );
});

test("player metadata ignores denied and unrelated radio requests", (t) => {
  const current = cdn + "id=current&sabr=1";
  const blocked = cdn + "id=denied&sabr=1";
  globalThis.window = {
    ytInitialPlayerResponse: info,
    ytcfg: { get: (key) => (key.endsWith("_NAME") ? "2" : "test-version") },
  };
  globalThis.document = { querySelector: () => null };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  t.mock.method(performance, "getEntriesByType", () => [
    { name: current, responseStatus: 200 },
    { name: blocked, responseStatus: 403 },
    { name: cdn + "itag=123", responseStatus: 200 },
  ]);
  const response = readYouTube(id);
  assert.deepEqual(response.completedSabr, [current]);
  assert.deepEqual(response.resources, [cdn + "itag=123"]);
  assert.equal(response.clientName, 2);
});
test("manual refresh excludes old direct media and retains a new URL", async (t) => {
  const info = {
    videoDetails: details,
    streamingData: { adaptiveFormats: [{ ...video }, audio] },
  };
  const [job] = youtubeTracks(info, id);
  assert.equal(job.youtubeId, id);
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response("var ytInitialPlayerResponse=" + JSON.stringify(info)),
  );
  assert.deepEqual(await refreshYouTube(job), []);
  info.streamingData.adaptiveFormats[0].url += "&fresh=1";
  const [entry] = await refreshYouTube(job);
  assert.deepEqual(entry.urls, [video.url + "&fresh=1", audio.url]);
});
