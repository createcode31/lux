export { buildSabrFormat } from "googlevideo/utils";
import { SabrStream } from "googlevideo/sabr-stream";
import { Logger } from "googlevideo/utils";

function expired(url) {
  const expiry = Number(url.searchParams.get("expire"));
  return expiry > 0 && expiry * 1000 <= Date.now();
}

function sabrError(code, message) {
  return Object.assign(new Error(message), { code });
}

// The extension has broad host access. Restrict the SABR client (including
// server-directed URL changes) to the HTTPS media endpoint.
export function isStreamURL(value) {
  try {
    const url = new URL(value);
    if (expired(url)) return false;
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      /(^|\.)googlevideo\.com$/.test(url.hostname) &&
      url.pathname === "/videoplayback"
    );
  } catch {
    return false;
  }
}

export async function downloadSabr({ urls, sabr }, report) {
  const [videoFormat, audioFormat] = sabr.formats;
  const sizes = [videoFormat.contentLength, audioFormat.contentLength];
  const expected = sizes.every((n) => n > 0) ? sizes[0] + sizes[1] : 0;
  const status = "YouTube · SABR 分段下载";
  let failure;
  let requestCount = 0;
  let bytes = 0;
  let last = -Infinity;
  Logger.getInstance().setLogLevels();
  const stream = new SabrStream({
    ...sabr,
    serverAbrStreamingUrl: urls[0],
    async fetchFunction(url, init) {
      // A job can sit in session storage beyond the playback URL's lifetime.
      if (expired(new URL(url))) {
        failure = sabrError("SABR_EXPIRED", "YouTube 分段地址已过期");
        throw failure;
      }
      if (!isStreamURL(url)) throw Error("无效的 YouTube 媒体地址");
      requestCount++;
      const response = await fetch(url, {
        ...init,
        redirect: "error",
        credentials: "omit",
      });
      if (!response.ok) {
        if (response.status === 403) {
          failure = expired(new URL(url))
            ? sabrError("SABR_EXPIRED", "YouTube 分段地址已过期（HTTP 403）")
            : sabrError(
                "SABR_DENIED",
                "YouTube 拒绝了" +
                  (requestCount > 1 ? "后续" : "首个") +
                  "分段请求（HTTP 403）",
              );
        } else {
          failure = sabrError(
            "SABR_HTTP",
            "YouTube 分段请求失败（HTTP " + response.status + "）",
          );
        }
      }
      return response;
    },
  });
  stream.on("streamProtectionStatusUpdate", ({ status }) => {
    if (status === 2 || status === 3) {
      failure = sabrError(
        "SABR_VERIFICATION",
        "YouTube 要求额外的播放验证，当前无法下载",
      );
      void stream.abort();
    }
  });
  // An end marker alone does not guarantee all earlier segments arrived.
  const lastSegments = new Map();
  stream.on("trackStateUpdate", (tracks) => {
    for (const track of [tracks.video, tracks.audio]) {
      const end = track.bufferedRangeSummary?.endSegmentIndex;
      if (end == null) continue;
      const previous = lastSegments.get(track.type) ?? 0;
      if (end > previous + 1) {
        failure = sabrError("SABR_INCOMPLETE", "SABR 分段缺失，已停止保存");
        void stream.abort();
        return;
      }
      lastSegments.set(track.type, end);
    }
  });
  // Drain both outputs concurrently. The SABR client applies backpressure
  // to both tracks if either stream fills its buffer.
  async function collect(input) {
    const reader = input.getReader();
    const chunks = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      bytes += value.byteLength;
      const now = performance.now();
      if (now - last >= 100) {
        report({
          status,
          bytes,
          expected,
          fraction: expected ? Math.min(bytes / expected, 0.99) : null,
        });
        last = now;
      }
    }
    const blob = new Blob(chunks);
    if (!blob.size) throw Error("空媒体轨道");
    return blob;
  }
  report({ status, bytes, expected, fraction: 0 });
  try {
    const { videoStream, audioStream } = stream.start({
      videoFormat,
      audioFormat,
      maxRetries: 0,
      isPostLiveDvr: false,
    });
    const files = await Promise.all([
      collect(videoStream),
      collect(audioStream),
    ]);
    if (failure) throw failure;
    report({ status, bytes, fraction: 1 });
    return files;
  } catch (e) {
    if (!stream.isAborted && !stream.isErrored) await stream.abort();
    if (failure) throw failure;
    throw Error("YouTube SABR 分段接收失败，请在原播放页重新解析", {
      cause: e,
    });
  }
}
