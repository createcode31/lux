const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const dir = process.cwd() + "/dist",
  url = "chrome-extension://illkjnhloikjjjbdcobpphfpddoplanf/";
(async () => {
  const ctx = await chromium.launchPersistentContext("", {
    channel: "chromium",
    args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir],
  });
  ctx.setDefaultTimeout(30000);
  ctx.on("page", (p) => p.on("pageerror", (e) => console.error(e)));
  try {
    const site = await ctx.newPage();
    await site.goto("http://127.0.0.1:17632/");
    const p = await ctx.newPage();
    await site.bringToFront();
    await p.goto(url + "popup.html");
    const button = p
      .locator("article")
      .filter({ hasText: "HLS" })
      .first()
      .locator("button");
    const [l] = await Promise.all([ctx.waitForEvent("page"), button.click()]);
    await l.getByText("已保存到影库").waitFor();
    await l.reload();
    await l.getByText("▶ 播放").click();
    await l.waitForSelector("video[src]");
    const [d] = await Promise.all([
      l.waitForEvent("download"),
      l.getByText("导出").click(),
    ]);
    const duration = execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      await d.path(),
    ]);
    assert(Math.abs(Number(duration) - 4) < 0.1);
    l.on("dialog", (d) => d.accept());
    await l.getByText("删除").click();
    await l.waitForSelector("article", { state: "detached" });
  } catch (error) {
    for (const page of ctx.pages())
      console.error(
        page.url(),
        await page
          .locator("body")
          .innerText({ timeout: 1000 })
          .catch(() => ""),
      );
    throw error;
  } finally {
    await ctx.close();
  }
})();
