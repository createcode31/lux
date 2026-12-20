import { downloadSabr } from "./sabr.js";
import { readMedia } from "./transfer.js";
import { segments } from "./media.js";
import createCore from "./ffmpeg-core.js";
async function fetchPart(url, backups, size, report) {
  let failure;
  for (const source of [url, ...backups]) {
    try {
      return await readMedia(source, size, report);
    } catch (e) {
      failure = e;
    }
  }
  throw failure;
}
async function collectFiles({ urls, hls, audio, backups = [], sizes = [] }) {
  const tracks = hls ? [await segments(urls[0])] : urls.map((u) => [u]);
  if (audio) tracks.push(await segments(audio));
  const files = [];
  let count = 0;
  const total = tracks.reduce((sum, track) => sum + track.length, 0);
  const totalBytes =
    sizes.length === total && sizes.every((s) => s > 0)
      ? sizes.reduce((a, b) => a + b, 0)
      : 0;
  let saved = 0;
  let lastUpdate = -Infinity;
  for (const [index, track] of tracks.entries()) {
    const parts = [];
    for (const url of track) {
      const status =
        total === 1 ? "下载中" : "下载中 · " + (count + 1) + " / " + total;
      const report = (received, length, force = false) => {
        const now = performance.now();
        if (!force && now - lastUpdate < 100) return;
        lastUpdate = now;
        const bytes = saved + received;
        const expected = totalBytes || (total === 1 ? length : 0);
        const fraction = expected
          ? bytes / expected
          : length
            ? (count + received / length) / total
            : total > 1
              ? count / total
              : null;
        postMessage({ status, bytes, expected, fraction });
      };
      report(0, sizes[count], true);
      const part = await fetchPart(
        url,
        backups[index] || [],
        sizes[count],
        report,
      );
      report(part.size, part.size, true);
      saved += part.size;
      count++;
      parts.push(part);
    }
    files.push(new Blob(parts, { type: parts[0].type }));
  }
  return files;
}
async function download(job) {
  const { urls, hls, mux, container, sabr } = job;
  const files = sabr
    ? await downloadSabr(job, (update) =>
        postMessage({ ...update, sabrProgress: true }),
      )
    : await collectFiles(job);
  const ext =
    container || new URL(urls[0]).pathname.split(".").pop().toLowerCase();
  const types = {
    mp4: "video/mp4",
    webm: "video/webm",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    ogg: "audio/ogg",
    wav: "audio/wav",
  };
  if (!hls && files.length === 1 && types[ext])
    return { blob: files[0].slice(0, files[0].size, types[ext]), ext };
  postMessage({ status: "FFmpeg · 正在合并音视频" });
  const core = await createCore({
    locateFile: (name) => new URL(name, import.meta.url).href,
  });
  let lastMerge = -1;
  core.setProgress(({ progress }) => {
    if (
      !Number.isFinite(progress) ||
      progress < 0 ||
      progress > 1 ||
      progress - lastMerge < 0.01
    )
      return;
    lastMerge = progress;
    postMessage({ status: "FFmpeg · 正在合并音视频", fraction: progress });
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
  const output = container === "webm" ? "webm" : "mp4";
  const name = "out." + output;
  if (core.exec(...args, "-c", "copy", name) !== 0)
    throw Error("FFmpeg 封装失败，请尝试其他播放源");
  return {
    blob: new Blob([core.FS.readFile(name)], { type: types[output] }),
    ext: output,
  };
}
onmessage = async (e) => {
  try {
    postMessage(await download(e.data));
  } catch (error) {
    postMessage({ error: error.message, code: error.code });
  }
};
