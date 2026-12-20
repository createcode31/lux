import { get, segments } from "./media.js";
import createCore from "./ffmpeg-core.js";
async function fetchPart(url, backups) {
  let failure;
  for (const source of [url, ...backups]) {
    try {
      const r = await get(source);
      if (/text\/html|application\/json/i.test(r.headers.get("content-type")))
        throw Error("服务器未返回媒体内容");
      const blob = await r.blob();
      if (!blob.size) throw Error("媒体内容为空");
      return blob;
    } catch (e) {
      failure = e;
    }
  }
  throw failure;
}
async function download({ urls, hls, audio, mux, backups = [] }) {
  const tracks = hls ? [await segments(urls[0])] : urls.map((u) => [u]);
  if (audio) tracks.push(await segments(audio));
  const files = [];
  let count = 0;
  const total = tracks.reduce((sum, track) => sum + track.length, 0);
  for (const [index, track] of tracks.entries()) {
    const parts = [];
    for (const url of track) {
      postMessage({
        status: "下载中 · " + ++count + " / " + total,
      });
      parts.push(await fetchPart(url, backups[index] || []));
    }
    files.push(new Blob(parts, { type: parts[0].type }));
  }
  const ext = new URL(urls[0]).pathname.split(".").pop().toLowerCase();
  const types = {
    mp4: "video/mp4",
    webm: "video/webm",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    ogg: "audio/ogg",
    wav: "audio/wav",
  };
  if (!hls && urls.length === 1 && types[ext])
    return { blob: files[0].slice(0, files[0].size, types[ext]), ext };
  postMessage({ status: "FFmpeg · 正在合并音视频" });
  const core = await createCore({
    locateFile: (name) => new URL(name, import.meta.url).href,
  });
  const args = [];
  for (const [i, file] of files.entries()) {
    const name = "input" + i;
    core.FS.writeFile(name, new Uint8Array(await file.arrayBuffer()));
    args.push("-i", name);
  }
  if (!hls && !mux && files.length > 1) {
    core.FS.writeFile(
      "list.txt",
      files.map((_, i) => "file input" + i).join("\n"),
    );
    args.splice(0, args.length, "-f", "concat", "-safe", "1", "-i", "list.txt");
  } else if (files.length === 2) args.push("-map", "0:v:0", "-map", "1:a:0");
  if (core.exec(...args, "-c", "copy", "out.mp4") !== 0)
    throw Error("FFmpeg 封装失败，请尝试其他播放源");
  return {
    blob: new Blob([core.FS.readFile("out.mp4")], { type: "video/mp4" }),
    ext: "mp4",
  };
}
onmessage = async (e) => {
  try {
    postMessage(await download(e.data));
  } catch (error) {
    postMessage({ error: error.message });
  }
};
