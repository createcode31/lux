const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const dir = process.cwd() + "/dist",
  url = "chrome-extension://illkjnhloikjjjbdcobpphfpddoplanf/";
(async () => {
  const ctx = await chromium.launchPersistentContext("", {
    channel: "chromium",
    args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir],
  });
  ctx.setDefaultTimeout(30000);
  ctx.on("page", (p) => p.on("pageerror", (e) => console.error(e)));
  try {
    const site = await ctx.newPage();
    await site.goto("http://127.0.0.1:17632/");
    const p = await ctx.newPage();
    await site.bringToFront();
    await p.goto(url + "popup.html");
    const button = p
      .locator("article")
      .filter({ hasText: "HLS" })
      .first()
      .locator("button");
    const [l] = await Promise.all([ctx.waitForEvent("page"), button.click()]);
    await l.getByText("已保存到影库").waitFor();
    await l.reload();
    await l.getByText("▶ 播放").click();
    await l.waitForSelector("video[src]");
    assert.equal(await l.locator("video").evaluate((v) => v.loop), true);
    const [d] = await Promise.all([
      l.waitForEvent("download"),
      l.getByText("导出").click(),
    ]);
    const duration = execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      await d.path(),
    ]);
    assert(Math.abs(Number(duration) - 4) < 0.1);
    l.on("dialog", (d) => d.accept());
    await l.getByText("删除").click();
    await l.waitForSelector("article", { state: "detached" });

    // No extension clipboard permission: a real user paste is sufficient.
    const paste = async (text) => {
      const input = l.locator("#url");
      await l.bringToFront();
      await input.fill(text);
      await input.selectText();
      await l.keyboard.press("Control+c");
      await input.fill("");
      await input.blur();
      await l.keyboard.press("Control+v");
    };
    await paste("http://127.0.0.1:17632/video.mp4");
    await l.locator("#list article").waitFor();
    assert.match(await l.locator("#list").innerText(), /video/);
    await l.getByText("删除").click();
    await l.waitForSelector("article", { state: "detached" });

    const cdn = "https://fixture.bilivideo.com/";
    const pageURL = "https://www.bilibili.com/video/BV1qM4y1w716/";
    const dash = {
      video: [
        {
          id: 80,
          codecid: 7,
          height: 1080,
          base_url: cdn + "bad.m4s",
          backup_url: [cdn + "video.m4s"],
        },
        { id: 64, codecid: 7, height: 720, baseUrl: cdn + "video.m4s" },
      ],
      audio: [{ codecs: "mp4a.40.2", baseUrl: cdn + "audio.m4s" }],
    };
    await ctx.route(cdn + "**", (route) => {
      const path = route.request().url().slice(cdn.length);
      if (path === "bad.m4s") return route.fulfill({ status: 403 });
      const file = path === "video.m4s" ? "video.mp4" : "audio.m4a";
      return route.fulfill({
        path: process.env.FIXTURE_DIR + "/" + file,
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    });
    await ctx.route(pageURL, (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          '<title>Bilibili fixture</title><video src="blob:fixture"></video><script>window.__playinfo__=' +
          JSON.stringify({ data: { dash } }) +
          "</script>",
      }),
    );
    await site.goto(pageURL);
    const popup = await ctx.newPage();
    await site.bringToFront();
    await popup.goto(url + "popup.html");
    await popup.getByText(/1080p/).waitFor();
    assert.equal(await popup.locator("article").count(), 2);
    await popup.close();
    await paste(pageURL);
    await l
      .locator("#choices article")
      .filter({ hasText: "1080p" })
      .locator("button")
      .click();
    await l.locator("#list article").waitFor();
    const [mp4] = await Promise.all([
      l.waitForEvent("download"),
      l.getByText("导出").click(),
    ]);
    const streams = execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type",
      "-of",
      "csv=p=0",
      await mp4.path(),
    ]).toString();
    assert.match(streams, /audio/);
    assert.match(streams, /video/);

    await l.getByText("删除").click();
    await l.locator("#list article").waitFor({ state: "detached" });
    const ytID = "Gnbch2osEeo";
    const ytURL = "https://www.youtube.com/watch?v=" + ytID;
    const media = "https://fixture.googlevideo.com/videoplayback?itag=";
    const videoFile = process.env.FIXTURE_DIR + "/video.mp4";
    const audioFile = process.env.FIXTURE_DIR + "/audio.m4a";
    const length = (file) => String(require("node:fs").statSync(file).size);
    const ytInfo = {
      videoDetails: { videoId: ytID, title: "YouTube fixture" },
      streamingData: {
        formats: [
          { url: media + "18", mimeType: "video/mp4", qualityLabel: "360p" },
        ],
        adaptiveFormats: [
          {
            itag: 137,
            url: media + "137",
            qualityLabel: "1080p",
            mimeType: "video/mp4",
            contentLength: length(videoFile),
          },
          {
            itag: 140,
            url: media + "140",
            mimeType: "audio/mp4",
            contentLength: length(audioFile),
          },
        ],
      },
    };
    await ctx.route(ytURL, (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          '<title>YouTube fixture</title><div id="movie_player"><video src="blob:fixture"></video></div><script>document.getElementById("movie_player").getPlayerResponse=()=>(' +
          JSON.stringify(ytInfo) +
          ")</script>",
      }),
    );
    let release;
    const audioReady = new Promise((resolve) => {
      release = resolve;
    });
    await ctx.route("https://fixture.googlevideo.com/**", async (route) => {
      const isAudio = route.request().url() === media + "140";
      if (isAudio) await audioReady;
      await route.fulfill({
        path: isAudio ? audioFile : videoFile,
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    });
    await site.goto(ytURL);
    const ytPopup = await ctx.newPage();
    await site.bringToFront();
    await ytPopup.goto(url + "popup.html");
    await ytPopup.getByText(/1080p/).waitFor();
    assert.equal(await ytPopup.locator("article").count(), 2);
    await ytPopup.close();
    await paste("https://youtu.be/" + ytID);
    await l
      .locator("#choices article")
      .filter({ hasText: "1080p" })
      .locator("button")
      .click();
    try {
      await l.waitForFunction(() => {
        const meter = document.querySelector("progress");
        return meter.offsetWidth > 0 && meter.value > 0 && meter.value < 1;
      });
      assert.match(await l.locator("#bytes").innerText(), /KB.*KB/);
    } finally {
      release();
    }
    await l.locator("#list article").waitFor();
    assert.match(await l.locator("#list").innerText(), /YouTube fixture/);
    await l.locator("progress").waitFor({ state: "hidden" });
    const [ytFile] = await Promise.all([
      l.waitForEvent("download"),
      l.getByText("导出").click(),
    ]);
    const tracks = execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type",
      "-of",
      "csv=p=0",
      await ytFile.path(),
    ]).toString();
    assert.match(tracks, /video/);
    assert.match(tracks, /audio/);
    await l.getByText("删除").click();
    await l.locator("#list article").waitFor({ state: "detached" });
    const { player, packet } = await import("./sabr-fixture.js");
    const sabrInfo = player(ytID);
    const { readFileSync } = require("node:fs");
    const files = [readFileSync(videoFile), readFileSync(audioFile)];
    let requests = 0;
    await ctx.route(
      "https://fixture.googlevideo.com/videoplayback?sabr=1**",
      (route) => {
        if (route.request().method() === "OPTIONS")
          return route.fulfill({
            status: 204,
            headers: {
              "Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Methods": "POST",
              "Access-Control-Allow-Headers": "content-type",
            },
          });
        if (route.request().method() !== "POST" || ++requests > 2)
          return route.abort();
        return route.fulfill({
          contentType: "application/vnd.yt-ump",
          body: packet(sabrInfo, files, requests),
          headers: { "Access-Control-Allow-Origin": "*" },
        });
      },
    );
    await site.evaluate((info) => {
      document.getElementById("movie_player").getPlayerResponse = () => info;
    }, sabrInfo);
    await paste(ytURL);
    const quality = l.locator("#choices article").filter({ hasText: "SABR" });
    await quality.nth(1).waitFor();
    await quality.filter({ hasText: "720p" }).locator("button").click();
    await l.locator("#list article").waitFor();
    assert.equal(requests, 2);
    const [sabrExport] = await Promise.all([
      l.waitForEvent("download"),
      l.getByText("导出").click(),
    ]);
    const probe = JSON.parse(
      execFileSync("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,duration",
        "-of",
        "json",
        await sabrExport.path(),
      ]),
    );
    assert.deepEqual(probe.streams.map((s) => s.codec_type).sort(), [
      "audio",
      "video",
    ]);
    for (const track of probe.streams)
      assert(Math.abs(Number(track.duration) - 4) < 0.1);

    // A 403 must evict the saved session job. The new watch-page lookup
    // offers other media but never auto-downloads a replacement.
    await l.getByText("删除").click();
    await l.locator("#list article").waitFor({ state: "detached" });
    const radioID = "ZtgzKBrU1GY";
    const watch = "https://www.youtube.com/watch?v=" + radioID;
    const radio = watch + "&list=RD" + radioID + "&start_radio=1";
    const deniedInfo = player(radioID);
    deniedInfo.streamingData.serverAbrStreamingUrl =
      "https://denied.googlevideo.com/videoplayback?sabr=1&id=radio";
    let denied = 0,
      lookups = 0;
    await ctx.route("https://denied.googlevideo.com/**", (route) => {
      const headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "content-type",
      };
      if (route.request().method() === "OPTIONS")
        return route.fulfill({ status: 204, headers });
      denied++;
      return route.fulfill({ status: 403, headers });
    });
    await ctx.route(watch, (route) => {
      lookups++;
      const page =
        lookups === 1
          ? deniedInfo
          : {
              ...ytInfo,
              videoDetails: { videoId: radioID, title: "New watch source" },
            };
      return route.fulfill({
        contentType: "text/html",
        body:
          "<script>var ytInitialPlayerResponse=" +
          JSON.stringify(page) +
          "</script>",
        headers: {
          "Access-Control-Allow-Origin": new URL(url).origin,
          "Access-Control-Allow-Credentials": "true",
        },
      });
    });
    await paste(radio);
    await l
      .locator("#choices article")
      .filter({ hasText: "720p" })
      .locator("button")
      .click();
    await l.locator("#progress").filter({ hasText: "HTTP 403" }).waitFor();
    assert.equal(new URL(l.url()).hash, "");
    assert.equal(await l.locator("#list article").count(), 0);
    assert.equal(denied, 1);
    await l.getByRole("button", { name: "重新获取播放源" }).click();
    await l.locator("#choices article").filter({ hasText: "1080p" }).waitFor();
    assert.equal(await l.locator("#list article").count(), 0);
    assert.equal(lookups, 2);
    assert.equal(denied, 1);
    await l
      .locator("#choices article")
      .filter({ hasText: "1080p" })
      .locator("button")
      .click();
    await l
      .locator("#list article")
      .filter({ hasText: "New watch source" })
      .waitFor();
    await l.reload();
    await l.locator("#list article").waitFor();
    assert.equal(denied, 1);
  } catch (error) {
    for (const page of ctx.pages())
      console.error(
        page.url(),
        await page
          .locator("body")
          .innerText({ timeout: 1000 })
          .catch(() => ""),
      );
    throw error;
  } finally {
    await ctx.close();
  }
})();
