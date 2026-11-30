# Agent Note：插件后台发送语音

Status: implemented

## 问题

在 ChatLuna V2 → OneBot → LLOneBot → QQ 的链路中，模型链接模式让模型用 reply 发送 `<audio src="外链">`。V2 出站对 http(s) 外链原样透传（宿主 `packages/chat/core/src/plugins/media.ts` 的 `sendMedia`），由 LLOneBot 自行拉取和转码。慢源时，LLOneBot 用了约 112 秒才送达，而 OneBot 适配器 60 秒就判定回执超时，reply 报告「部分消息未发出」，但语音其实稍后送达。主回复一直卡在这一步，模型和用户看到的都是误报。

## 决策

新增 `voice` 模式并设为默认：

- 插件在前台搜索并解析直链，选定单曲后立即返回进行中提示（`VOICE_DELIVERY_HINT`），不调用 `call.end()`，模型照常回复文字。
- 插件在后台执行三步：
  1. `MusicClient.download` 下载一次，60 秒超时，20MB 上限。
  2. `platformVoice` 用宿主导出的 `transcodeVoice` 转码：OneBot 转 SILK，其他平台保留原音频。
  3. 用 `ctx.chat.send(route, h.audio('data:...'))` 提交。宿主 media 步骤存储数据，识别为已是 SILK，按内联上限以 `base64://` 交给适配器，LLOneBot 不再拉取外链。
- 结果语义：
  - 提交前失败：只兜底发送一次文字链接。
  - 提交后返回空 messageIds（Koishi `Session.send` 会吞掉超时错误），或出现非离线异常：记为「状态未知，可能稍后送达，不重发」。
  - `ChatOfflineError`：记为未发送。
- 告知 bot：用 `ChatMessage.notice('music-voice', ...)` 以 `observe` 写入调用方 agent，只记录不唤醒。宿主有 `background` 服务时，用 `adopt` 登记 `notify: 'silent'` 任务，模型可以用 `background_read` / `background_stop` 查询或停止；没有该服务时，任务绑定插件生命周期运行。

## 备选方案

- 只调大 OneBot `responseTimeout`：不会加快发送，更慢的请求依然会误报。
- 插件直接调用 `chatluna_storage`：data URI 已经由宿主 media 步骤入库并编码，插件不需要多依赖一个服务。
- 由宿主转码：插件先转码，可以在提交前区分「转码失败」和「提交后状态未知」，并据此决定是否兜底。
- `notify: 'next'` 或 `'wake'`：会多触发一轮模型回复；用户选择静默记录。
- 结束模型循环：会让 bot 在语音送达前不说话，所以不结束。

## 影响

- 插件新增运行时依赖 `@chatluna/chat`（`ChatOfflineError`）、`@chatluna/message`、`@chatluna/transform`，以及可选服务 `background`。
- 发送误报只在插件路径上消除，宿主的 reply/OneBot 回执语义未改动。
- 转码后超过宿主 `inlineLimit`（默认 5MB）的语音会以 publicUrl 或 `file://` 交给适配器，跨容器部署时需要配置公开地址。
- 尚未完成 OneBot 实机验收，包括单语音气泡、慢源只兜底一次、回执超时后迟到成功不重发这三项。

## 补充：下载限速（2026-11-30）

OneBot 沙箱验收（LLBot）复现了慢源兜底：网易 CDN 单连接约 30KB/s，7.4MB 的歌曲单连接需要约 4 分钟，60 秒超时后改发了链接。另有 Meting 源返回约 40MB 的无损文件，超过 20MB 上限。

处理：
- 下载先用 1 字节 Range 探测总长，再分段并行拉取（最多 32 段、每段至少 256KB），超时放宽到 90 秒。
- 解析阶段跳过超过上限的媒体源。
- 宿主的 `ctx.http` 在运行时会把并行分段排在同一连接上，因此音频请求改用 `stream-fetch.ts` 的 node:http(s) 独立 socket。

修复后同一首歌下载 13.1 秒、转码 2 秒，送达一条语音。

同期宿主快照把 `isVoiceIn` 改为 async，插件已改为 await。
