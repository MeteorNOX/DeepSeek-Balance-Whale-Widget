# Windows 独立窗口

宿主在 Windows x64 启动 Windows PowerShell 5.1。脚本以带 BOM 的 UTF-8 保存，使用 WPF 和 WebView2 Evergreen Runtime。SDK 来源和许可见 [sdk/NOTICE.md](sdk/NOTICE.md)。

## 生命周期

- 宿主从 DSH 已绑定的回环监听器获取地址，每次启动生成独立凭据。WebView2 在首次导航前写入仅限 `/dsh-whale/` 的 HttpOnly 会话 Cookie。关闭窗口、进程退出或插件卸载时撤销凭据。
- 标准输入传递置顶和退出命令，标准输出回报有效画面。两条管道仅属于本次进程。父进程消失或输入管道关闭时，子进程退出。
- 窗口只允许导航到指定的 `window.html`，拒绝重定向和弹窗。页面消息须来自同一地址。拖动编号用于忽略上一次捕获的迟到回调。

## 输入区域

窗口启动时区域为空。页面完成初始化并返回包含已加载角色的有效矩形后，原生层将 CSS 坐标映射到客户区像素，使用 `SetWindowRgn` 同时裁剪画面和输入。全屏遮罩不计入区域。显示器工作区、DPI 或客户区尺寸变化后重新映射。

页面脚本无响应超过 1 秒时清空区域。启动超过 30 秒未就绪，或运行期间超过 6.5 秒没有有效心跳，宿主会撤销凭据并恢复页内挂件。

## 来源

最初的透明覆盖窗口实现来自社区 fork [lvxingye/DeepSeek-Balance-Whale-Widget](https://github.com/lvxingye/DeepSeek-Balance-Whale-Widget)；透明区域的 HWND 裁剪、Chromium 承载窗口输入保护与拖动收尾参考并改写了社区 PR [#273](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/273)（@ilovemiku520，MIT）。本仓库在其上适配了 DSH Desktop 0.16 的会话准入方式，并加入外部语音字幕流。
