import { Parser } from "m3u8-parser";
export async function get(url, headers, signal = AbortSignal.timeout(60000)) {
  if (!/^https?:\/\//i.test(url)) throw Error("不支持此地址");
  const response = await fetch(url, {
    credentials: "omit",
    headers,
    signal,
  });
  if (!response.ok) {
    const error = Error("HTTP " + response.status);
    if ([403, 410].includes(response.status)) error.code = "MEDIA_DENIED";
    throw error;
  }
  return response;
}
async function playlist(url) {
  const r = await get(url);
  const p = new Parser();
  p.push(await r.text());
  p.end();
  return { m: p.manifest, absolute: (u) => new URL(u, r.url).href };
}
export async function variants(url) {
  const { m, absolute } = await playlist(url);
  if (!m.playlists?.length) return [{ url, label: "HLS" }];
  return m.playlists.map(({ uri, attributes: a }) => {
    const tracks = Object.values(m.mediaGroups?.AUDIO?.[a.AUDIO] || {});
    const audio = tracks.find((t) => t.default) || tracks[0];
    return {
      url: absolute(uri),
      audio: audio?.uri ? absolute(audio.uri) : undefined,
      label:
        "HLS · " +
        (a.RESOLUTION?.height
          ? a.RESOLUTION.height + "p"
          : Math.round(a.BANDWIDTH / 1000) + " kbps"),
    };
  });
}
export async function segments(url) {
  const { m, absolute } = await playlist(url);
  if (!m.endList || !m.segments.length) throw Error("仅支持完整点播列表");
  const parts = [];
  let init;
  for (const s of m.segments) {
    if (s.key || s.byterange || s.map?.byterange || s.discontinuity)
      throw Error("暂不支持加密、间断或字节范围分片");
    if (s.map && init !== s.map.uri) {
      init = s.map.uri;
      parts.push(absolute(init));
    }
    parts.push(absolute(s.uri));
  }
  return parts;
}
