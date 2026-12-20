import { http, showSources } from "./sources.js";
const $ = (s) => document.querySelector(s);
const channel = new BroadcastChannel("lux");
const db = new Promise((resolve, reject) => {
  const r = indexedDB.open("lux", 1);
  r.onupgradeneeded = () =>
    r.result.createObjectStore("media", { keyPath: "id" });
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
async function store(method, arg) {
  const tx = (await db).transaction(
    "media",
    method === "getAll" ? "readonly" : "readwrite",
  );
  const r = tx.objectStore("media")[method](arg);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(r.result);
    tx.onabort = () => reject(tx.error);
  });
}
const player = $("video");
let playing;
function stop() {
  URL.revokeObjectURL(player.src);
  player.removeAttribute("src");
  player.load();
  $("section").hidden = true;
  playing = null;
}
function action(label, fn) {
  const b = document.createElement("button");
  b.textContent = label;
  b.onclick = fn;
  return b;
}
function size(n) {
  return n < 1048576
    ? Math.ceil(n / 1024) + " KB"
    : (n / 1048576).toFixed(1) + " MB";
}
async function render() {
  const items = (await store("getAll")).sort((a, b) => b.date - a.date);
  $("#total").textContent =
    items.length +
    " 个条目　·　" +
    size(items.reduce((n, i) => n + i.blob.size, 0));
  if (playing && !items.some((i) => i.id === playing)) stop();
  const list = $("#list");
  const query = $("input[type=search]").value.toLowerCase();
  list.replaceChildren();
  for (const { id, title, date, blob, ext } of items) {
    if (!title.toLowerCase().includes(query)) continue;
    const row = document.createElement("article"),
      text = document.createElement("div"),
      meta = document.createElement("small");
    text.textContent = title;
    meta.textContent = [
      ext.toUpperCase(),
      size(blob.size),
      new Date(date).toLocaleString(),
    ].join("　·　");
    text.append(meta);
    const play = action("▶ 播放", () => {
      stop();
      playing = id;
      $("section").hidden = false;
      $("h2").textContent = title;
      player.src = URL.createObjectURL(blob);
      player
        .play()
        .catch(
          () =>
            ($("#progress").textContent = "播放失败，请导出后使用本地播放器"),
        );
      window.scrollTo(0, 0);
    });
    play.className = "primary";
    row.append(
      text,
      play,
      action("导出", () => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download =
          title.slice(0, 120).replace(/[\\/:*?"<>|]/g, "_") + "." + ext;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      }),
      action("删除", async () => {
        if (!confirm("从影库删除「" + title + "」？")) return;
        await store("delete", id);
        channel.postMessage("refresh");
        render();
      }),
    );
    list.append(row);
  }
  if (!list.children.length)
    list.textContent = items.length
      ? "没有匹配的条目"
      : "影库还是空的。打开视频网页，点击 Lux 图标下载。";
}
channel.onmessage = render;
$("input[type=search]").oninput = render;
const meter = $("progress");
function updateProgress({ status, fraction, bytes, expected }) {
  $("#transfer").hidden = false;
  $("#stage").textContent = status;
  if (Number.isFinite(fraction)) {
    meter.value = Math.max(0, Math.min(1, fraction));
    $("#percent").textContent = Math.floor(meter.value * 100) + "%";
  } else {
    meter.removeAttribute("value");
    $("#percent").textContent = "";
  }
  $("#bytes").textContent =
    bytes == null
      ? ""
      : (bytes ? size(bytes) : "0 KB") +
        (expected ? " / " + size(expected) : "");
}
let busy = false;
async function download(job, id = crypto.randomUUID()) {
  if (busy) throw Error("请等待当前下载完成");
  busy = true;
  $("#import button").disabled = true;
  $("#progress").textContent = "";
  updateProgress({ status: "准备下载…" });
  try {
    await chrome.storage.session.set({ [id]: job });
    history.replaceState(null, "", "#" + id);
    try {
      await save(job, id);
    } catch (e) {
      $("#progress").textContent = "下载失败 · " + e.message + " · 可刷新重试";
    }
  } finally {
    $("#transfer").hidden = true;
    busy = false;
    $("#import button").disabled = false;
  }
}
async function save(job, id) {
  const worker = new Worker("download.js", { type: "module" });
  try {
    const file = await new Promise((resolve, reject) => {
      worker.onerror = () => reject(Error("无法启动下载模块"));
      worker.onmessage = ({ data }) => {
        if (data.error) reject(Error(data.error));
        else if (data.status) updateProgress(data);
        else resolve(data);
      };
      worker.postMessage(job);
    });
    updateProgress({ status: "写入影库…" });
    await store("put", { id, title: job.title, date: Date.now(), ...file });
    await chrome.storage.session.remove(id);
    history.replaceState(null, "", location.pathname);
    $("#progress").textContent = "已保存到影库";
    channel.postMessage("refresh");
    await render();
  } finally {
    worker.terminate();
  }
}
async function start() {
  await render();
  const id = location.hash.slice(1);
  if (!id) return;
  const job = (await chrome.storage.session.get(id))[id];
  if (!job) throw Error("任务已过期，请重新选择");
  await download(job, id);
}

const input = $("#url");
const status = $("#status");
let resolving = false;
$("#import").onsubmit = async (e) => {
  e.preventDefault();
  if (busy || resolving) return;
  resolving = true;
  $("#import button").disabled = true;
  $("#progress").textContent = "";
  $("#choices").replaceChildren();
  try {
    await showSources({
      url: input.value.trim(),
      list: $("#choices"),
      status,
      auto: true,
      async download(entry) {
        $("#choices").replaceChildren();
        status.textContent = entry.title;
        await download(entry);
      },
    });
  } catch (e) {
    status.textContent = e.message;
  } finally {
    resolving = false;
    $("#import button").disabled = busy;
  }
};
document.addEventListener("paste", (e) => {
  if (e.target.closest("input[type=search],textarea,[contenteditable]")) return;
  const text = e.clipboardData?.getData("text/plain").trim();
  if (!text) return;
  const url = text.match(/https?:\/\/[^\s<>"，。】]+/i)?.[0];
  if (!http(url)) {
    status.textContent = "剪贴板中没有可用的视频网址";
    return;
  }
  e.preventDefault();
  if (busy || resolving) {
    status.textContent = "请等待当前任务完成后再粘贴";
    return;
  }
  input.value = url;
  $("#import").requestSubmit();
});
start().catch(
  (e) => ($("#progress").textContent = e.message + " · 可刷新重试"),
);
