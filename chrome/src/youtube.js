import { isStreamURL, buildSabrFormat } from "./sabr.js";
import { variants } from "./media.js";

// Keep the video ID independent of playlist, time and sharing parameters.
export function youtubeId(url) {
  const { hostname, pathname, searchParams } = new URL(url);
  let id;
  if (hostname === "youtu.be") id = pathname.split("/")[1];
  else if (/(^|\.)youtube(?:-nocookie)?\.com$/.test(hostname)) {
    id =
      pathname === "/watch"
        ? searchParams.get("v")
        : pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/)?.[1];
  }
  return /^[\w-]{11}$/.test(id || "") ? id : null;
}

// Runs in MAIN. On a YouTube SPA navigation the initial response can still
// belong to the previous video. Return only playback metadata for this ID.
export function readYouTube(id) {
  const player =
    document.querySelector(
      "ytd-reel-video-renderer[is-active] .html5-video-player",
    ) || document.querySelector("#movie_player, #shorts-player");
  const watch = document.querySelector("ytd-watch-flexy");
  const candidates = [
    () => player?.getPlayerResponse?.(),
    () => watch?.playerData,
    () => window.ytInitialPlayerResponse,
  ];
  let response;
  for (const read of candidates) {
    try {
      const r = read();
      if (r?.videoDetails?.videoId === id) {
        response = r;
        if (r.streamingData) break;
      }
    } catch {
      /* Player may be between two videos. */
    }
  }
  if (!response) return null;
  const { videoDetails, streamingData, playabilityStatus } = response;
  const requests = performance
    .getEntriesByType("resource")
    .filter((e) => e.name.includes("/videoplayback?"))
    .slice(-100);
  const resources = requests
    .filter(
      (e) =>
        (!e.responseStatus || e.responseStatus < 400) &&
        !/[?&]sabr=/.test(e.name),
    )
    .map((e) => e.name);
  const completedSabr = requests
    .filter(
      (e) =>
        (e.responseStatus === 200 ||
          (!e.responseStatus && e.encodedBodySize > 0)) &&
        /[?&]sabr=1(?:&|$)/.test(e.name),
    )
    .map((e) => e.name);
  const currentSrc = player?.querySelector("video")?.currentSrc;

  return {
    videoDetails: {
      videoId: id,
      title: videoDetails.title,
      isLive: videoDetails.isLive,
    },
    playabilityStatus: {
      status: playabilityStatus?.status,
      reason: playabilityStatus?.reason,
    },
    streamingData,
    videoPlaybackUstreamerConfig:
      response.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig
        ?.videoPlaybackUstreamerConfig,
    clientName:
      Number(window.ytcfg?.get?.("INNERTUBE_CONTEXT_CLIENT_NAME")) || undefined,
    clientVersion: window.ytcfg?.get?.("INNERTUBE_CONTEXT_CLIENT_VERSION"),
    currentSrc,
    resources,
    completedSabr,
  };
}

// Parse the JSON assignment in a pasted watch page without executing page JS.
export function initialResponse(html) {
  const match =
    /(?:\bytInitialPlayerResponse|window\["ytInitialPlayerResponse"\])\s*=\s*\{/.exec(
      html,
    );
  if (!match) return null;
  const start = match.index + match[0].length - 1;
  let depth = 0,
    quoted = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quoted && c === "\\") {
      i++;
      continue;
    }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === "{") depth++;
    if (c === "}" && --depth === 0) return JSON.parse(html.slice(start, i + 1));
  }
  return null;
}

function mediaURL(value) {
  if (!value) return;
  try {
    const u = new URL(value);
    if (
      u.protocol !== "https:" ||
      u.username ||
      u.password ||
      !/(^|\.)googlevideo\.com$/.test(u.hostname)
    )
      return;
    if (
      u.pathname !== "/videoplayback" ||
      u.searchParams.has("sq") ||
      u.searchParams.has("sabr")
    )
      return;
    const expiry = Number(u.searchParams.get("expire"));
    if (expiry && expiry * 1000 <= Date.now()) return;
    return u;
  } catch {
    return;
  }
}

// A resource timeline can include ads and previous videos. Match both the
// format and byte length; don't treat an arbitrary segment as a complete file.
function observedURL(format, resources) {
  if (!Number(format.contentLength) || !format.itag) return;
  for (const u of resources) {
    const q = u.searchParams;
    if (
      q.get("itag") !== String(format.itag) ||
      q.get("clen") !== String(format.contentLength)
    )
      continue;
    if (q.get("mime") !== format.mimeType.split(";")[0]) continue;
    return u;
  }
}
function source(format, resources) {
  if (
    format.drmFamilies?.length ||
    format.licenseInfos?.length ||
    !format.mimeType
  )
    return;
  const direct = mediaURL(format.url);
  const u = observedURL(format, resources) || direct;
  if (!u) return;
  // Retain the original encoding of the player URL and request the full
  // representation instead of one buffered playback range.
  if (u.searchParams.has("range")) {
    if (u.searchParams.get("sparams")?.split(",").includes("range")) return;
    u.search = u.search
      .slice(1)
      .split("&")
      .filter((p) => !p.startsWith("range="))
      .join("&");
  }
  const type = format.mimeType.split(";")[0];
  if (!/^(video|audio)\/(mp4|webm)$/.test(type)) return;
  return {
    ...format,
    url: u.href,
    backups:
      direct && direct.href !== u.href && !direct.searchParams.has("range")
        ? [direct.href]
        : [],
    ext: type.split("/")[1],
    size: Number(format.contentLength || u.searchParams.get("clen")) || 0,
  };
}
function codec(f) {
  if (/avc1/i.test(f.mimeType)) return "H.264";
  if (/av01/i.test(f.mimeType)) return "AV1";
  if (/vp0?9/i.test(f.mimeType)) return "VP9";
  return f.ext.toUpperCase();
}

// The initial metadata may predate the player's current CDN allocation.
// Only consider successful media requests from this page with the exact
// same media ID. A radio playlist can include ads and adjacent tracks.
function playerEndpoint(value, completed = []) {
  const advertised = new URL(value);
  const mediaId = advertised.searchParams.get("id");
  if (!mediaId) return advertised;
  for (const raw of [...completed].reverse()) {
    if (!isStreamURL(raw)) continue;
    const u = new URL(raw);
    const q = u.searchParams;
    if (
      q.get("id") !== mediaId ||
      q.get("sabr") !== "1" ||
      q.has("range") ||
      q.has("sq")
    )
      continue;
    if (
      [...q.keys()].some((k) =>
        /^(pot|token|access_token|auth|key|cookie|authorization)$/i.test(k),
      )
    )
      continue;
    return u;
  }
  return advertised;
}

function sameEndpoint(a, b) {
  const key = (raw) => {
    const url = new URL(raw);
    // The request number is not a new source.
    url.searchParams.delete("rn");
    url.searchParams.sort();
    return url.href;
  };
  return key(a) === key(b);
}

export function youtubeTracks(response, id) {
  if (response?.videoDetails?.videoId !== id || response.videoDetails.isLive)
    return [];
  const data = response.streamingData;
  if (
    !data ||
    data.licenseInfos?.length ||
    (response.playabilityStatus?.status &&
      response.playabilityStatus.status !== "OK")
  )
    return [];
  const current = mediaURL(response.currentSrc);
  const resources = (response.resources || [])
    .map(mediaURL)
    .filter(Boolean)
    .reverse();
  const get = (items) =>
    (items || []).map((f) => source(f, resources)).filter(Boolean);
  const adaptive = get(data.adaptiveFormats);
  const audio = adaptive
    .filter((f) => f.mimeType.startsWith("audio/"))
    .sort(
      (a, b) =>
        Number(!!b.audioTrack?.audioIsDefault) -
          Number(!!a.audioTrack?.audioIsDefault) || b.bitrate - a.bitrate,
    );
  const choices = [];
  function add(video, sound) {
    const files = sound ? [video, sound] : [video];
    const quality =
      video.qualityLabel || (video.height ? video.height + "p" : video.quality);
    choices.push({
      youtubeId: id,
      title: response.videoDetails.title || id,
      label: [
        "YouTube",
        quality,
        codec(video),
        video.ext.toUpperCase(),
        sound ? "音视频合并" : "音视频",
      ]
        .filter(Boolean)
        .join(" · "),
      urls: files.map((f) => f.url),
      sizes: files.map((f) => f.size),
      backups: files.map((f) => f.backups),
      mux: !!sound,
      container: video.ext,
    });
  }
  // HTML5 progressive playback can provide the complete file even when
  // the response lists the format but omits its URL and size.
  for (const format of data.formats || []) {
    const active =
      current &&
      String(format.itag) === current.searchParams.get("itag") &&
      !current.searchParams.has("range");
    const f = source(
      active ? { ...format, url: current.href } : format,
      resources,
    );
    if (f?.mimeType.startsWith("video/")) add(f);
  }
  for (const f of adaptive) {
    if (!f.mimeType.startsWith("video/")) continue;
    const sound = audio.find((a) => a.ext === f.ext);
    if (sound) add(f, sound);
  }
  if (choices.length || !isStreamURL(data.serverAbrStreamingUrl))
    return choices;
  const config =
    response.videoPlaybackUstreamerConfig ||
    response.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig
      ?.videoPlaybackUstreamerConfig;
  if (!config) return choices;
  const endpoint = playerEndpoint(
    data.serverAbrStreamingUrl,
    response.completedSabr,
  );
  const clientVersion =
    response.clientVersion || endpoint.searchParams.get("cver");
  const formats = (data.adaptiveFormats || []).filter(
    (f) => f.itag && !f.drmFamilies?.length && !f.licenseInfos?.length,
  );
  const audioFormats = formats
    .filter((f) => f.mimeType?.startsWith("audio/"))
    .sort(
      (a, b) =>
        Number(!!b.audioTrack?.audioIsDefault) -
          Number(!!a.audioTrack?.audioIsDefault) || b.bitrate - a.bitrate,
    );
  // Unlike direct URLs every quality uses the same endpoint. Select the
  // actual video and audio representations when the user starts a job.
  for (const video of formats) {
    const ext = video.mimeType?.match(/^video\/(mp4|webm)\b/)?.[1];
    if (!ext) continue;
    const sound = audioFormats.find(
      (f) => f.mimeType.split(";")[0] === "audio/" + ext,
    );
    if (!sound) continue;
    choices.push({
      youtubeId: id,
      title: response.videoDetails.title || id,
      label: [
        endpoint.href === data.serverAbrStreamingUrl
          ? "YouTube · SABR"
          : "YouTube · SABR · 播放中",
        video.qualityLabel || video.quality,
        codec({ ...video, ext }),
        ext.toUpperCase(),
      ]
        .filter(Boolean)
        .join(" · "),
      urls: [endpoint.href],
      container: ext,
      mux: true,
      sabr: {
        videoId: id,
        clientInfo: {
          clientName: response.clientName || 1,
          clientVersion: clientVersion || undefined,
        },
        videoPlaybackUstreamerConfig: config,
        formats: [video, sound].map(buildSabrFormat),
      },
    });
  }
  return choices;
}

async function fromTab(id, tabId) {
  if (tabId == null) {
    const tabs = await chrome.tabs.query({
      url: [
        "*://*.youtube.com/*",
        "*://*.youtube-nocookie.com/*",
        "*://youtu.be/*",
      ],
    });
    tabId = tabs
      .filter((t) => t.url && youtubeId(t.url) === id)
      .sort(
        (a, b) =>
          Number(!!b.audible) - Number(!!a.audible) ||
          (b.lastAccessed || 0) - (a.lastAccessed || 0),
      )[0]?.id;
  }
  if (tabId == null) return null;
  const frames = await chrome.scripting
    .executeScript({
      target: { tabId },
      world: "MAIN",
      func: readYouTube,
      args: [id],
    })
    .catch(() => []);
  return frames[0]?.result;
}

async function fromWatchPage(id) {
  const r = await fetch(
    "https://www.youtube.com/watch?v=" + encodeURIComponent(id),
    {
      credentials: "include",
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    },
  );
  if (!r.ok) throw Error("YouTube 播放页返回 HTTP " + r.status);
  const html = await r.text();
  const initial = initialResponse(html);
  if (
    !initial ||
    (initial.videoDetails?.videoId && initial.videoDetails.videoId !== id)
  )
    throw Error("YouTube 未返回当前视频的播放信息");
  return {
    ...initial,
    clientName:
      Number(
        html.match(/"INNERTUBE_CONTEXT_CLIENT_NAME"\s*:\s*"?(\d+)/)?.[1],
      ) || undefined,
    clientVersion: html.match(
      /"INNERTUBE_CONTEXT_CLIENT_VERSION"\s*:\s*"([\d.]+)"/,
    )?.[1],
  };
}

async function playerChoices(response, id) {
  if (!response || response.videoDetails?.videoId !== id) return [];
  const choices = youtubeTracks(response, id);
  const data = response.streamingData;
  const manifest = data?.hlsManifestUrl;
  if (
    !manifest ||
    response.videoDetails.isLive ||
    data.licenseInfos?.length ||
    (response.playabilityStatus?.status &&
      response.playabilityStatus.status !== "OK")
  )
    return choices;
  // A player can advertise both HLS and SABR. Do not hide one behind the other.
  try {
    const u = new URL(manifest);
    if (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      /(^|\.)googlevideo\.com$/.test(u.hostname)
    ) {
      const playlists = await variants(u.href);
      const hls = playlists.map(({ url, label, audio }) => ({
        youtubeId: id,
        title: response.videoDetails.title || id,
        urls: [url],
        label: "YouTube · " + label,
        hls: true,
        audio,
      }));
      return choices[0]?.sabr ? [...hls, ...choices] : [...choices, ...hls];
    }
  } catch (e) {
    if (!choices.length) throw e;
  }
  return choices;
}

export async function youtube(id, tabId) {
  let response = await fromTab(id, tabId);
  const options = await playerChoices(response, id);
  if (options.length) return options;
  if (!response?.videoDetails?.isLive) {
    const page = await fromWatchPage(id);
    response = {
      ...page,
      resources: response?.resources,
      currentSrc: response?.currentSrc,
    };
    const fresh = await playerChoices(response, id);
    if (fresh.length) return fresh;
  }
  if (response?.videoDetails?.isLive) throw Error("暂不支持 YouTube 直播");
  if (response?.playabilityStatus?.reason)
    throw Error("YouTube · " + response.playabilityStatus.reason);
  if (response?.streamingData?.serverAbrStreamingUrl)
    throw Error(
      "YouTube 返回了 SABR 地址，但缺少可配对的轨道或播放配置，请在正片播放后重试",
    );
  throw Error("YouTube 未提供可直接下载的音视频地址，请播放正片后重试");
}

// Re-resolve metadata only. Never resubmit a failed SABR request or pick a
// different quality in the background. All choices require a new user click.
export async function refreshYouTube(job) {
  const id = job.sabr?.videoId ?? job.youtubeId;
  if (!/^[\w-]{11}$/.test(id)) throw Error("视频编号无效");
  const response = await fromWatchPage(id);
  if (
    response.playabilityStatus?.reason &&
    response.playabilityStatus.status !== "OK"
  )
    throw Error("YouTube · " + response.playabilityStatus.reason);
  const options = await playerChoices(response, id);
  return options.filter(
    (o) =>
      o.audio !== job.audio ||
      o.urls.length !== job.urls.length ||
      o.urls.some((url, i) => !sameEndpoint(url, job.urls[i])),
  );
}
