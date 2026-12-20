import { get } from "./media.js";

// Limit inactivity, not total duration. Reset after every chunk.
export async function readMedia(url, expected, report) {
  const controller = new AbortController();
  let timer;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(Error("媒体接收超时")), 60000);
  };
  reset();
  try {
    return await receive(
      url,
      expected,
      (bytes, total) => {
        reset();
        report(bytes, total);
      },
      controller.signal,
    );
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// Consume the stream as it arrives. If a CDN returns only the first byte
// range, resume at the exact offset and reject gaps or repeated ranges.
async function receive(url, expected, report, signal) {
  let received = 0;
  let total = Number(expected) || 0;
  let type;
  const chunks = [];
  do {
    const response = await get(
      url,
      received ? { Range: "bytes=" + received + "-" } : undefined,
      signal,
    );
    type = response.headers.get("content-type") || "";
    if (/text\/html|application\/(json|vnd\.yt-ump)/i.test(type))
      throw Error("服务器未返回媒体内容");
    const partial = response.status === 206;
    const range = response.headers
      .get("content-range")
      ?.match(/^bytes (\d+)-(\d+)\/(\d+)$/i);
    if (
      (received && !partial) ||
      (partial &&
        (!range ||
          Number(range[1]) !== received ||
          Number(range[2]) >= Number(range[3])))
    )
      throw Error("媒体分段不连续，请重新解析");
    const length = partial
      ? Number(range[3])
      : Number(response.headers.get("content-length"));
    if (!total && length > 0 && !response.headers.has("content-encoding"))
      total = length;
    if (!response.body) throw Error("媒体内容为空");
    const reader = response.body.getReader();
    const before = received;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      report(received, total);
    }
    if (received === before) throw Error("媒体内容为空");
    if (!partial) break;
    if (received !== Number(range[2]) + 1 || total !== Number(range[3]))
      throw Error("媒体分段长度异常");
  } while (received < total);
  if (total && received !== total) throw Error("媒体长度不符，请重新解析");
  return new Blob(chunks, { type });
}
