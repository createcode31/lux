// Use only the media hosts used by Bilibili, even when the page provides the URL.
function cdn(url) {
  try {
    if (typeof url !== "string" || !/^(https?:)?\/\//i.test(url)) return;
    const u = new URL(url, "https://www.bilibili.com/");
    if (
      !/^https?:$/.test(u.protocol) ||
      u.username ||
      u.password ||
      !/(^|\.)(bilivideo\.(com|cn)|bilivideo\.net|acgvideo\.com|bilibili\.com)$/i.test(
        u.hostname,
      )
    )
      return;
    u.protocol = "https:";
    return u.href;
  } catch {
    return;
  }
}

export function videoId(url) {
  const u = new URL(url);
  if (!/(^|\.)bilibili\.com$/i.test(u.hostname)) return;
  const id = u.pathname.match(/^\/video\/(BV[\da-z]+|av\d+)(?:\/|$)/i)?.[1];
  if (!id) return;
  const page = Number(u.searchParams.get("p")) || 1;
  return { id, page };
}

// This function executes in the page's main world. Do not return cookies or
// the full initial state (which also contains user information).
export function readPlayer() {
  const state = window.__INITIAL_STATE__ || {};
  const video = state.videoData || {};
  const play = window.__playinfo__ || window.__PLAYINFO__;
  return {
    id: video.bvid || state.bvid,
    aid: video.aid || state.aid,
    cid: state.cid || video.cid,
    pages: video.pages?.map(({ cid }) => cid),
    title: video.title,
    data: play?.data || play?.result || play,
    originalURL: performance.getEntriesByType("navigation")[0]?.name,
    resources: performance
      .getEntriesByType("resource")
      .map((e) => e.name)
      .filter((u) => /\.m4s(\?|$)/i.test(u))
      .slice(-100),
  };
}

function isPeer(url) {
  return /(^|\.)mcdn\.bilivideo\.cn$/.test(new URL(url).hostname);
}
function addresses(track) {
  const urls = [
    track.baseUrl || track.base_url || track.url,
    ...(track.backupUrl || track.backup_url || []),
  ]
    .map(cdn)
    .filter(Boolean);
  // Keep peer nodes as a last resort when a regular CDN is available.
  return [...new Set(urls)].sort(
    (a, b) => Number(isPeer(a)) - Number(isPeer(b)),
  );
}
function bitrate(a, b) {
  return (b.bandwidth || 0) - (a.bandwidth || 0);
}
function codec(track) {
  const code = track.codecs || "";
  if (/^avc/i.test(code) || track.codecid === 7) return "H.264";
  if (/^hev|^hvc/i.test(code) || track.codecid === 12) return "HEVC";
  if (/^av01/i.test(code) || track.codecid === 13) return "AV1";
  return code;
}
export function tracks(data, title) {
  if (!data) return [];
  const choices = [];
  const dash = data.dash || {};
  const audio = [...(dash.audio || [])]
    .filter((a) => addresses(a).length)
    .sort(bitrate);
  const best = audio.find((a) => a.codecs?.startsWith("mp4a")) || audio[0];
  const videos = [...(dash.video || [])].sort(
    (a, b) =>
      b.id - a.id ||
      Number(codec(b) === "H.264") - Number(codec(a) === "H.264"),
  );
  for (const v of videos) {
    const video = addresses(v);
    if (!video.length) continue;
    const i = data.accept_quality?.indexOf(v.id);
    const quality =
      data.accept_description?.[i] ||
      (v.height ? v.height + "p" : "画质 " + v.id);
    const sources = best ? [video, addresses(best)] : [video];
    choices.push({
      title,
      label: ["哔哩哔哩", quality, codec(v), best ? "音视频" : "仅视频"]
        .filter(Boolean)
        .join(" · "),
      urls: sources.map((a) => a[0]),
      backups: sources.map((a) => a.slice(1)),
      mux: !!best,
    });
  }
  if (data.durl?.length) {
    const parts = data.durl.map(addresses);
    if (parts.every((a) => a.length))
      choices.push({
        title,
        label: "哔哩哔哩 · " + (data.format || "视频"),
        urls: parts.map((a) => a[0]),
        backups: parts.map((a) => a.slice(1)),
      });
  }
  return choices;
}

async function api(path, params) {
  const r = await fetch(
    "https://api.bilibili.com/x/" + path + "?" + new URLSearchParams(params),
    {
      credentials: "include",
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!r.ok) throw Error("HTTP " + r.status);
  const result = await r.json();
  if (result.code !== 0 || !result.data)
    throw Error(result.message || "接口没有返回数据");
  return result.data;
}

// Only pair complete media URLs from the same known part. Switching episodes
// leaves unrelated requests in the performance timeline.
function recent(resources, cid, title) {
  if (!cid) return [];
  let video, audio;
  for (const raw of resources || []) {
    const url = cdn(raw);
    if (!url) continue;
    const match = new URL(url).pathname.match(
      /\/(\d+)(?:_nb\d+)?(?:-\d+)?-(30\d{3})(?:-[^/]*)?\.m4s$/,
    );
    if (match?.[1] !== String(cid)) continue;
    if (/^302/.test(match[2])) audio = url;
    else if (/^30[01]/.test(match[2])) video = url;
  }
  return video && audio
    ? [
        {
          title,
          label: "哔哩哔哩 · 当前播放 · 音视频",
          urls: [video, audio],
          mux: true,
        },
      ]
    : [];
}

export async function bilibili({ id, page }, title, tabId) {
  let player = {};
  if (tabId != null) {
    const frames = await chrome.scripting
      .executeScript({ target: { tabId }, world: "MAIN", func: readPlayer })
      .catch(() => []);
    player = frames[0]?.result || {};
  }
  const byAid = /^av/i.test(id);
  const same = byAid ? String(player.aid) === id.slice(2) : player.id === id;
  const target = same ? player.pages?.[page - 1] : undefined;
  const matches = (!player.id && !player.aid) || same;
  const initial = player.originalURL && videoId(player.originalURL);
  const current =
    (!initial || (initial.id === id && initial.page === page)) &&
    (target && player.cid ? String(target) === String(player.cid) : page === 1);
  if (matches && current) {
    const options = tracks(player.data, title || player.title || id);
    if (options.length) return options;
  }
  let cid =
    target || (same && page === 1 && !player.pages?.length ? player.cid : null);
  const params = byAid ? { aid: id.slice(2) } : { bvid: id };
  try {
    if (!cid) {
      const view = await api("web-interface/view", params);
      cid = view.pages?.[page - 1]?.cid || (page === 1 ? view.cid : null);
      if (!cid) throw Error("未找到该分 P");
      title = title || view.title;
    }
    const data = await api("player/playurl", {
      ...(byAid ? { avid: id.slice(2) } : params),
      cid,
      qn: 127,
      fnval: 4048,
      fnver: 0,
      fourk: 1,
    });
    const options = tracks(data, title || id);
    if (options.length) return options;
    throw Error("没有可用的音视频轨道");
  } catch (e) {
    const fallback = recent(player.resources, cid, title || id);
    if (fallback.length) return fallback;
    // A pasted URL may not have an open tab. Some pages still embed the
    // player JSON when the separate playurl endpoint isn't available.
    try {
      const r = await fetch(
        "https://www.bilibili.com/video/" + id + "/?p=" + page,
        {
          credentials: "include",
          signal: AbortSignal.timeout(10000),
        },
      );
      if (r.ok) {
        const html = await r.text();
        const json = html.match(
          /window\.__playinfo__\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/i,
        )?.[1];
        if (json) {
          const info = JSON.parse(json);
          const options = tracks(info.data || info.result, title || id);
          if (options.length) return options;
        }
      }
    } catch {
      /* Keep the original API failure for the user. */
    }
    throw Error(
      "B 站解析失败（" +
        e.message +
        "）。请在浏览器中打开视频并确认能播放，再点击插件。",
    );
  }
}
