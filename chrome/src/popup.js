import { http, showSources } from "./sources.js";
const $ = (id) => document.getElementById(id);
const library = (hash) =>
  chrome.tabs.create({ url: chrome.runtime.getURL("library.html") + hash });
$("open").onclick = () => library("");
async function scan() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!http(tab?.url)) throw Error("请在普通网页中打开 Lux");
  const title = tab.title || new URL(tab.url).hostname;
  $("title").textContent = title;
  await showSources({
    url: tab.url,
    title,
    tabId: tab.id,
    list: $("list"),
    status: $("status"),
    async download(entry) {
      const id = crypto.randomUUID();
      await chrome.storage.session.set({ [id]: entry });
      await library("#" + id);
      window.close();
    },
  });
}
scan().catch((e) => ($("status").textContent = e.message));
