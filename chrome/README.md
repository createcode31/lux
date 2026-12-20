## Lux · Chrome MV3

下载 lux-chrome.zip，解压到固定目录。在 chrome://extensions 开启开发者模式，选择「加载已解压的扩展程序」，选中包含 manifest.json 的目录。升级时覆盖原目录并重新加载扩展，避免卸载导致数据丢失。

1. 打开有权保存的视频，开始播放后点击 Lux。弹窗会扫描页面媒体元素、资源记录，并用 Go WASM 尝试解析当前网址。
2. 选择播放源，点击下载。请保持新打开的影库页运行，失败或中断可刷新重试。未完成任务的信息只在当前浏览器会话内保存。
3. 点击「我的影库」或打开扩展选项，搜索、播放、导出或删除。成品在扩展的 IndexedDB 中，建议及时导出重要文件。卸载扩展会清除影库。

需要 HTTP/HTTPS 网站访问权限以读取播放信息并跨域下载。只在用户操作后扫描页面。没有自建后端。仅适合小文件，处理时会占用内存。支持直链、常见未加密 HLS 点播和部分音视频分轨。直播、DRM、仅 blob 地址、需要特殊请求头或登录的来源可能不可用。Instagram 和西瓜视频的专用解析器依赖本地文件缓存，浏览器版仅使用页面检测。播放格式取决于 Chrome 解码支持。

### 构建

在 chrome 目录使用 Go 1.24.13、Node 22 和 zip，执行 npm ci 和 bash build.sh。加载 dist 目录或分发 lux-chrome.zip。测试需要 FFmpeg、Python 3 和 npx playwright install chromium，运行 bash smoke.sh。

打包的单线程 [@ffmpeg/core 0.12.10](https://www.npmjs.com/package/@ffmpeg/core/v/0.12.10) 采用 [GPL-2.0-or-later](https://www.gnu.org/licenses/old-licenses/gpl-2.0.html)，[源码及构建脚本](https://github.com/ffmpegwasm/ffmpeg.wasm)。播放器和解析器全部从本地加载。
