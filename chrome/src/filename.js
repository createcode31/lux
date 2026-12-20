// Leave room for the extension and Chrome's duplicate file suffix on
// filesystems that limit each component to 255 UTF-8 bytes.
export function exportName(title, ext) {
  const encoder = new TextEncoder();
  let name = "",
    bytes = 0;
  for (const char of title.normalize().replace(/[\\/:*?"<>|\p{Cc}]/gu, "_")) {
    bytes += encoder.encode(char).length;
    if (bytes > 220) break;
    name += char;
  }
  name = name.trim().replace(/[. ]+$/, "") || "Lux";
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = "_" + name;
  return name + "." + ext;
}
