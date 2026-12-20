import { variants } from "./media.js";
const $ = (id) => document.getElementById(id);
const library = (hash) =>
  chrome.tabs.create({ url: chrome.runtime.getURL("library.html") + hash });
$("open").onclick = () => library("");
const seen = new Set();
const http = (u) => /^https?:\/\//i.test(u);
function add(entry, label) {
  const key = JSON.stringify([entry.urls, entry.audio]);
  if (seen.has(key) || !entry.urls.length || !entry.urls.every(http)) return;
  seen.add(key);
  const row = document.createElement("article"),
    info = document.createElement("div"),
    button = document.createElement("button");
  info.textContent = label + " · " + new URL(entry.urls[0]).hostname;
  button.textContent = "↓ 下载";
  button.className = "primary";
  button.onclick = async () => {
    button.disabled = true;
    try {
      const id = crypto.randomUUID();
      await chrome.storage.session.set({ [id]: entry });
      await library("#" + id);
      window.close();
    } catch (e) {
      button.disabled = false;
      $("status").textContent = e.message;
    }
  };
  row.append(info, button);
  $("list").append(row);
}
async function scan() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!http(tab?.url)) throw Error("请在普通网页中打开 Lux");
  const title = tab.title || new URL(tab.url).hostname;
  $("title").textContent = title;
  const frames = await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: () => {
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
    },
  });
  const worker = new Worker("extract.js");
  const extracted = new Promise((resolve) => {
    worker.onmessage = (e) => resolve(JSON.parse(e.data) || []);
    worker.onerror = () => resolve([]);
    setTimeout(() => resolve([]), 18000);
    worker.postMessage(tab.url);
  });
  const sources = new Map(frames.flatMap((f) => f.result || []));
  const tasks = [];
  for (const [url, label] of sources) {
    if (!http(url)) continue;
    if (/\.m3u8(\?|$)/i.test(url) || /mpegurl/i.test(label)) {
      tasks.push(
        variants(url)
          .then((items) =>
            items.forEach((v) =>
              add({ title, urls: [v.url], audio: v.audio, hls: true }, v.label),
            ),
          )
          .catch(() => add({ title, urls: [url], hls: true }, "HLS")),
      );
    } else
      add(
        { title, urls: [url] },
        label + " · " + new URL(url).pathname.split("/").pop().slice(-30),
      );
  }
  const data = await extracted;
  worker.terminate();
  for (const item of data) {
    if (!/^(audio|video)/.test(item.type)) continue;
    for (const stream of Object.values(item.streams || {})) {
      const urls = (stream.parts || []).map((p) => p.url);
      add(
        {
          title: item.title || title,
          urls,
          mux: stream.NeedMux,
          hls: /\.m3u8(\?|$)/i.test(urls[0]),
        },
        [item.site, stream.quality, stream.ext].filter(Boolean).join(" · "),
      );
    }
  }
  await Promise.all(tasks);
  $("status").textContent = seen.size
    ? seen.size + " 个播放选项 · 下载后在影库查看"
    : "未找到可下载的来源，请先播放再试";
}
scan().catch((e) => ($("status").textContent = e.message));
