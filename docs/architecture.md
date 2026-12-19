# 桌面窗口与语音字幕

| 模块 | 职责 |
| --- | --- |
| `lib/index.js` | 注册挂件路由，保留 DSH 会话校验，限制独立页面访问 |
| `lib/desktop-window.mjs` | 校验回环监听地址，管理子进程、会话、心跳、展示权和通知去重 |
| `assets/whale-widget.js` | 管理菜单、通知队列、展示切换、拖动和字幕长轮询 |
| `assets/window.html` | 挂载同一份挂件，计算可见矩形并报告初始化状态 |
| `native/window/whale-window.ps1` | 初始化 WPF 与 WebView2，更新主屏工作区和窗口区域 |
| `native/window/WhaleWindowBridge.cs` | 限制导航和消息来源，处理管道、异步快照和拖动捕获 |
| `native/window/WhaleWindowRegion.cs` | 将 CSS 矩形映射到客户区像素，裁剪窗口并保护 Chromium 承载窗口 |
| `tools/desktop-window.test.mjs` | 使用内存文件、模拟进程、页面和时钟进行隔离回归测试 |

宿主只在收到有效区域心跳后转移展示权。切换时传递角色、通知序号和关闭标记。位置由各自页面独立保存。字幕正文仅在当前页面处理。队列按等待交互、语音、预算、余额预警、每轮消耗的顺序展示。
