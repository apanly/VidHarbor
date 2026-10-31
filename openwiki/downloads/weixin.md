---
type: 平台下载集成
title: 微信视频号解析与下载
description: 说明微信视频号如何以严格的分享链接和元宝 Cookie 解析短时效媒体地址，再安全交给标准下载 worker。涵盖代理、取消、重试、Cookie 隔离及文件命名约束。
tags: [downloads, weixin, yuanbao, resolution]
openwiki:
  roles: [integration, workflow]
  change_kinds: [platform-integration, cancellation, security]
  source_paths: [src/weixin.ts, src/services/download.ts, src/download-worker.ts]
  symbols: [parseWeixinShareUrl, resolveWeixinVideo, createDirectDownload, DownloadWorker]
  test_paths: [test/unit/weixin.test.ts, test/integration/download-service.test.ts, test/integration/download-worker.test.ts]
  invariants: [视频号下载必须提供已配置的元宝 Cookie，且媒体文件名使用分享短 ID。]
  validation_commands: [npm test -- --run test/unit/weixin.test.ts test/integration/download-worker.test.ts]
verified:
  - by: openwiki/0.7.2
    at: 2026-10-31T15:11:20.586Z
sources:
  - id: openwiki-source-1024408ddb785dac3ca76564
    resource: repo://src/download-worker.ts
  - id: openwiki-source-ddab7907b96e887eb4c4faf9
    resource: repo://src/services/cookie-authorization.ts
  - id: openwiki-source-71e51fdd587e66e3fc3f092c
    resource: repo://src/services/download.ts
  - id: openwiki-source-a690fe3db56d531f392b9283
    resource: repo://src/weixin.ts
  - id: openwiki-source-e8a4d18fc0fe605b22b6eb5a
    resource: repo://test/integration/download-service.test.ts
  - id: openwiki-source-32c441a0f560635d286d3879
    resource: repo://test/integration/download-worker.test.ts
  - id: openwiki-source-57e81e0dbeec90afec032751
    resource: repo://test/unit/weixin.test.ts
generated: { by: "openwiki/0.7.2", at: "2026-10-31T15:11:20.586Z" }
---

# 微信视频号解析与下载

微信视频号不是由 yt-dlp 对分享页做常规元数据探测的平台。直连下载服务先识别微信候选主机，再通过专用解析器把分享短链转换为当前可用的 HTTPS 媒体 URL；此后仍复用标准队列、worker、归档和状态机。HTTP 入口是 `POST /api/downloads/direct/preview`（只预览）与 `POST /api/downloads/direct`（创建 `pending` 下载）；其通用请求与响应约定见 [HTTP 合同](../api/http-contract.md)，下载生命周期见[下载工作流](workflow.md)。

## 不可放宽的输入与凭据边界

候选识别只认 `weixin.qq.com` 或 `channels.weixin.qq.com` 两个精确主机名，但这**不是**最终 URL 契约。进入微信专用分支后，`parseWeixinShareUrl()` 只接受原样、规范的 `https://weixin.qq.com/sph/<短ID>`：必须是 HTTPS、无显式端口、用户名/密码、查询串和片段；路径只能包含一个 archive-safe 短 ID，不能多出斜杠、额外路径或百分号编码。因此 `channels.weixin.qq.com` 虽是候选主机，不能作为提交的分享 URL。

必须先在 `CookieAuthorizationService` 中配置 `yuanbao` 平台，文件名为 `yuanbao.cookies.txt`；未配置时预览、创建和重试都会以 `VALIDATION_ERROR` 拒绝，且不会发起解析。Cookie 存储服务以 `0700` 目录和 `0600` 文件管理配置，上传时流式校验 Netscape Cookie 格式，并先写入临时文件再原子重命名。有关配置 API 与运维边界参见[安全与配置](../operations/security-and-configuration.md)。

> **凭据隔离不变量：元宝 Cookie 只用于解析，绝不会传给 yt-dlp。** 它仅随对元宝解析端点的第一个请求发送；请求视频号 feed 时不携带 Cookie，worker 调用 yt-dlp 下载 CDN 媒体时也不设置 `--cookies`。代理可以同时用于解析和媒体下载，但不改变这一隔离。

## 解析协议、代理与取消

`resolveWeixinVideo()` 读取 Cookie 文件，并只将匹配元宝端点的条目组合成 `Cookie` 头：域名（含 `#HttpOnly_`）、子域规则、路径、安全标记和未过期时间都必须匹配。无匹配项或文件无法读取会得到 `VIDEO_FETCH_FAILED`；格式错误得到 `VIDEO_METADATA_INVALID`。它按如下两阶段 POST 运行：

```mermaid
sequenceDiagram
  participant Client
  participant Service as Download Service
  participant Resolver as Weixin Resolver
  participant Yuanbao
  participant Feed as Weixin Feed
  participant Worker
  participant Dlp as yt-dlp
  Client->>Service: preview or create share URL
  Service->>Resolver: share URL, Yuanbao Cookie, proxy
  Resolver->>Yuanbao: POST parse request with Cookie
  Yuanbao-->>Resolver: playable URL
  Resolver->>Feed: POST token and eid
  Feed-->>Resolver: title, author, HTTPS media URL
  Service-->>Client: preview or pending download
  Worker->>Resolver: resolve stored share URL again
  Resolver-->>Worker: current media URL
  Worker->>Dlp: download media URL without Cookie
```

图示说明显示元数据在预览/创建时解析，而实际下载前由 worker 再次解析保存的分享 URL；元宝 Cookie 仅位于解析调用边界。

1. 将原始分享 URL 以 `type: "video_channel_url"` 和 `scene: 1` 提交给 `https://yuanbao.tencent.com/api/weixin/get_parse_result`，从 `data.playable_url` 取得**恰好一个**非空 `token` 和 `eid`。
2. 以该 `token` 和 `eid` 请求 `https://channels.weixin.qq.com/finder-preview/api/feed/get_feed_info`。该请求有固定 `Origin` 与 `Referer`，没有 Cookie；结果必须给出非空描述、作者昵称及 HTTPS 视频地址。视频地址优先使用 `feedInfo.videoUrl`，缺失时才接受 `h264VideoInfo.videoUrl`。

若选择了代理，解析器为这两个请求共用一个固定 `ProxyAgent`，并在成功或失败后销毁。每个请求有 30 秒超时，非 2xx、网络/响应错误与超时归并为 `VIDEO_FETCH_FAILED`；无效 JSON、可播放 URL 凭据异常或不合格 feed 元数据归并为 `VIDEO_METADATA_INVALID`。解析器接受 `AbortSignal` 并传给 HTTPS 请求；worker 在捕获解析异常后优先检查取消信号，因此用户取消解析中的任务会归为 `canceled`，而非普通解析失败。

## 创建、持久化与重试

`previewDirectDownload()` 和 `createDirectDownload()` 都走同一专用探测：解析得到 `platform: "weixin"`、短 ID、标题和作者建议目录，时长为 `null`，不占用 yt-dlp 元数据任务。创建前仍检查 `(platform, platformVideoId)` 是否已有活跃或已完成下载，并沿用目标子目录校验和标准 `pending` 持久化。

微信任务不支持高级下载选项：输入必须等于默认视频选项；服务写入的 `advanced_options_json` 为 `null`。队列作业保留原始分享 URL、短 ID、目标子目录和所选代理 URL 快照，并用 `weixinCookieFilePath` 这一专用标记携带解析所需的 Cookie 路径，而不是普通 `cookieFilePath`。

失败、取消或中断后的 `retryDownload()` 保留数据库中的分享 URL和代理 URL 快照，却重新查询当前已配置的元宝 Cookie；如果 Cookie 已删除，不会把记录改回 `pending`。重试进入 worker 后会**再次解析保存的分享 URL**，绝不复用预览阶段或上次运行的媒体 URL。这是 CDN 地址可能带签名、会过期的关键处理方式；解析出的临时媒体 URL也不会写回下载记录。

## Worker 交接与产物

`DownloadWorker` 把状态从 `pending` 转为 `running` 后，在调用 `downloadMedia()` 前进行微信解析，并将返回的 `videoUrl` 作为 yt-dlp 输入。除 Cookie 外，选定代理仍传给 yt-dlp。视频号任务跳过缩略图下载；普通任务才尝试缩略图。

通用 CDN URL 的 yt-dlp `%(id)s` 可能包含签名查询信息并超过文件名限制。因此视频号输出模板固定为 `<platformVideoId>.%(ext)s`，即分享 URL 中的短 ID；下载完成后依照通用 worker 的目录校验、移动/归档、取消检查和数据库完成状态处理。解析或下载错误也沿用 worker 的错误脱敏路径，避免把代理凭据写入失败原因。

## 修改与验证重点

- 改变 URL 契约、Cookie 筛选、请求头、响应校验、超时、代理或解析取消行为时，修改 `src/weixin.ts`，并运行 `npm test -- --run test/unit/weixin.test.ts`。该测试覆盖严格 URL、Netscape 匹配、双请求、代理销毁、超时和不泄露敏感响应值的失败边界。
- 改变预览、创建或重试接线时，同时检查 `src/services/download.ts` 与 Cookie 服务；运行 `npm test -- --run test/integration/download-service.test.ts`。尤其保持“无元宝 Cookie 不改变重试状态”“微信高级选项固定默认值”和“专用 Cookie 标记”三个行为。
- 改变执行期行为时，检查 `src/download-worker.ts` 并运行 `npm test -- --run test/integration/download-worker.test.ts`。必须保留每次执行/重试重解析、取消优先、Cookie 不传 yt-dlp、短 ID 命名和无缩略图这五项约束。
