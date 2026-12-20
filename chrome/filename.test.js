import assert from "node:assert/strict";
import test from "node:test";
import { exportName } from "./src/filename.js";
test("long Chinese and emoji titles fit a filesystem component with their suffix", () => {
  const name = exportName("中".repeat(73) + "🎵".repeat(80), "webm");
  assert.equal(name, "中".repeat(73) + ".webm");
  assert.equal(exportName("NUL", "mp4"), "_NUL.mp4");
  assert.equal(exportName("a/b:c", "mp4"), "a_b_c.mp4");
});
