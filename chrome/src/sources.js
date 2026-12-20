import { youtubeId, youtube } from "./youtube.js";
import { variants } from "./media.js";
import { bilibili, videoId } from "./bilibili.js";

export function http(url) {
  try {
    const u = new URL(url);
    return (
      ["http:", "https:"].includes(u.protocol) && !u.username && !u.password
    );
  } catch {
    return false;
  }
}
function extract(url) {
  const worker = new Worker("extract.js");
  return new Promise((resolve) => {
    const finish = (items) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(items || []);
    };
    const timer = setTimeout(() => finish([]), 18000);
    worker.onmessage = (e) => finish(JSON.parse(e.data));
    worker.onerror = () => finish([]);
    worker.postMessage(url);
  });
}
function scanFrame() {
  const links = new Map();
  for (const el of document.querySelectorAll(
    "video,audio,video source,audio source",
  )) {
    for (const u of [el.currentSrc, el.src])
      if (u)
        links.set(
          u,
          el.videoHeight ? el.videoHeight + "p" : el.type || el.tagName,
        );
  }
  for (const { name } of performance.getEntriesByType("resource"))
    if (/\.(mp4|webm|mp3|m4a|m3u8)(\?|$)/i.test(name) && !links.has(name))
      links.set(name, new URL(name).pathname.split(".").pop());
  return [...links];
}
async function media(url, title, label, add) {
  if (/\.m3u8(\?|$)/i.test(url) || /mpegurl/i.test(label)) {
    for (const v of await variants(url))
      add({ title, urls: [v.url], audio: v.audio, hls: true, label: v.label });
  } else
    add({
      title,
      urls: [url],
      label: label + " · " + new URL(url).pathname.split("/").pop().slice(-30),
    });
}
async function resolve(url, title, tabId, add) {
  let u = new URL(url);
  if (u.hostname === "b23.tv") {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    await r.body?.cancel();
    u = new URL(r.url);
    url = u.href;
  }
  const yt = youtubeId(url);
  let youtubeError;
  if (yt) {
    try {
      const entries = await youtube(yt, tabId);
      for (const entry of entries) add(entry);
      return;
    } catch (e) {
      youtubeError = e;
      url = "https://www.youtube.com/watch?v=" + yt;
    }
  }
  const video = videoId(url);
  if (video) {
    if (tabId == null) {
      const tabs = await chrome.tabs.query({
        url: "*://*.bilibili.com/video/*",
      });
      const open = tabs.find((t) => {
        const v = t.url && videoId(t.url);
        return v?.id === video.id && v.page === video.page;
      });
      tabId = open?.id;
      title = open?.title;
    }
    for (const entry of await bilibili(video, title, tabId)) add(entry);
    return;
  }
  if (/\.(mp4|m4v|webm|mp3|m4a|ogg|wav|m3u8)$/i.test(u.pathname)) {
    await media(
      url,
      title ||
        u.pathname
          .split("/")
          .pop()
          .replace(/\.[^.]*$/, ""),
      "直链",
      add,
    );
    return;
  }
  const tasks = [];
  if (tabId != null && !yt) {
    const frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: scanFrame,
    });
    const sources = new Map(frames.flatMap((f) => f.result || []));
    for (const [link, label] of sources) {
      if (!http(link)) continue;
      tasks.push(
        media(link, title, label, add).catch(() =>
          add({ title, urls: [link], label: "HLS", hls: true }),
        ),
      );
    }
  }
  let found = false;
  for (const item of await extract(url)) {
    if (!/^(audio|video)/.test(item.type)) continue;
    for (const stream of Object.values(item.streams || {})) {
      const urls = (stream.parts || []).map((p) => p.url);
      if (!urls.length || !urls.every(http)) continue;
      found = true;
      add({
        title: item.title || title || u.hostname,
        urls,
        mux: stream.NeedMux,
        container:
          yt && ["mp4", "webm"].includes(stream.ext) ? stream.ext : undefined,
        hls: /\.m3u8(\?|$)/i.test(urls[0]),
        label: [item.site, stream.quality, stream.ext]
          .filter(Boolean)
          .join(" · "),
      });
    }
  }
  if (!found && youtubeError) throw youtubeError;
  await Promise.all(tasks);
}

export function showChoice(entry, list, status, download) {
  const row = document.createElement("article"),
    info = document.createElement("div"),
    button = document.createElement("button");
  info.textContent = entry.label + " · " + new URL(entry.urls[0]).hostname;
  button.textContent = "↓ 下载";
  button.className = "primary";
  button.onclick = async () => {
    button.disabled = true;
    try {
      await download(entry);
    } catch (e) {
      status.textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
  row.append(info, button);
  list.append(row);
}

export async function showSources({
  url,
  title,
  tabId,
  list,
  status,
  download,
  auto = false,
}) {
  if (!http(url)) throw Error("请输入完整的 HTTP 或 HTTPS 网址");
  list.replaceChildren();
  status.textContent = "正在查找播放源…";
  const choices = new Map();
  const show = (entry) => showChoice(entry, list, status, download);
  await resolve(url, title, tabId, (entry) => {
    const key = JSON.stringify([
      entry.urls,
      entry.audio,
      entry.sabr?.formats.map((f) => [f.itag, f.xtags]),
    ]);
    if (choices.has(key) || !entry.urls.length || !entry.urls.every(http))
      return;
    choices.set(key, entry);
    if (!auto) show(entry);
  });
  if (auto && choices.size === 1) {
    status.textContent = "";
    await download(choices.values().next().value);
    return;
  }
  if (auto) choices.forEach(show);
  status.textContent = choices.size
    ? choices.size + " 个播放选项 · 请选择下载"
    : "未找到可下载的来源，请打开视频播放页再试";
}
