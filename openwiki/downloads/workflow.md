---
type: 下载生命周期
title: 下载与音乐工作流
description: 追踪频道、直连和音乐下载从验证、签名选择、队列到归档、重试、取消及恢复的流程。
tags: [downloads, workflow, yt-dlp, filesystem, music]
verified:
  - by: openwiki/0.7.2
    at: 2026-12-12T18:21:15.904Z
sources:
  - id: openwiki-source-56dfc95c500bbf6763602ebf
    resource: repo://music/main.go
  - id: openwiki-source-1024408ddb785dac3ca76564
    resource: repo://src/download-worker.ts
  - id: openwiki-source-38d5bce26accf558f16b6ddf
    resource: repo://src/filesystem.ts
  - id: openwiki-source-e4312bf909d6e54fe6594dfa
    resource: repo://src/music-archive.ts
  - id: openwiki-source-7449e12ebddc40090d1c1689
    resource: repo://src/music.ts
  - id: openwiki-source-d9ad80634aab76b9d943a5d1
    resource: repo://src/routes/downloads.ts
  - id: openwiki-source-d9b845a7425932c3767a237e
    resource: repo://src/server.ts
  - id: openwiki-source-71e51fdd587e66e3fc3f092c
    resource: repo://src/services/download.ts
  - id: openwiki-source-3b39333881bf98480227668e
    resource: repo://src/yt-dlp-task-manager.ts
  - id: openwiki-source-9e54ab63f20309037dad7ed4
    resource: repo://test/integration/download-delete-recovery.test.ts
  - id: openwiki-source-4d625854b020061772fbbacf
    resource: repo://test/integration/music.test.ts
generated: { by: "openwiki/0.7.2", at: "2026-12-12T18:21:15.904Z" }
---

# 下载与音乐工作流

下载不是后台自动抓取频道的副作用：频道、直连和音乐下载均由用户调用下载 API 显式发起。`src/routes/downloads.ts` 负责 HTTP 输入、列表和文件交付；`src/services/download.ts` 负责创建前验证、SQLite 状态转换、重试、移动和删除；`DownloadWorker` 把持久化记录交给共享的 `YtDlpTaskManager` 执行。调度器、元数据预览和媒体下载共用该管理器，但只有 `media_download` 受下载并发槽位限制，相关运行时约束见 [yt-dlp 与调度](../runtime/yt-dlp-and-scheduling.md)。

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant Service
  participant DB
  participant Manager
  participant Worker
  participant YtDlp
  Client->>API: POST channel or direct
  API->>Service: parse and validate input
  Service->>Manager: metadata probe for normal direct URL
  Manager->>YtDlp: fetch metadata
  Service->>DB: insert pending download
  Service->>Worker: enqueue persisted job
  Worker->>Manager: submit media download
  Manager->>YtDlp: download into per-ID temp directory
  Worker->>DB: running progress updates
  Worker->>YtDlp: optional thumbnail
  Worker->>DB: completed or failed or canceled
```

图示为显式创建到 worker 收敛下载记录的主路径；普通直连创建在入库前额外探测元数据。

## 创建、验证与去重

- `POST /api/downloads/channel` 要求请求体恰有 `videoIds`、`proxyId` 和 `targetSubdirectory`。服务拒绝空数组、非法或重复视频 ID，从频道视频读取来源、平台和标题；`proxyId` 可为 `channel`、已有代理 ID 或 `null`。频道任务不保存高级下载选项。
- `POST /api/downloads/direct` 与 `POST /api/downloads/direct/preview` 接受 HTTPS URL、可选代理、完整的 `advancedOptions` 对象和目标子目录。普通 URL 在 `metadata_probe` 中调用 yt-dlp，且结果必须具有安全的 `id`、非空 `extractor_key` 和标题；预览只返回解析结果，不创建记录或入队。可配置的 Cookie 会按 URL 平台取用。
- [微信视频号](weixin.md) 是例外：服务以元宝 Cookie 解析分享 URL，禁止非默认高级选项，不走 yt-dlp 元数据探测；worker 在执行时再次解析临时媒体 URL，且不下载缩略图。
- 创建前会验证下载根目录可读、可写、可进入，且其 `realpath` 位于配置的下载挂载路径内。`targetSubdirectory` 的每一段均不能是空白、`.`、`..`、路径分隔符或控制字符；worker 在实际创建目录后仍以真实路径和包含关系复验，不能把服务层字符串校验当作防符号链接保证。

普通视频创建在 `BEGIN IMMEDIATE` 事务中插入 `pending`、`archive_layout = 'download_directory'`，然后才调用队列。记录保存代理 URL 快照而非代理外键，因此日后修改或删除代理不会改变任务的网络出口。相同 `(platform, platform_video_id)` 在 `pending`、`downloading`、`running`、`completed` 或 `deleting` 时不能再次创建；`failed`、`canceled`、`interrupted` 可由用户重试。

## 音乐搜索、签名选择与月度归档

`POST /api/downloads/music/search` 接受且仅接受 `source` 和 `query`，源为 `kugou` 或 `netease`，查询须非空、最多 120 字符且不含 NUL。服务调用 `dist/vidharbor-music search`，验证返回的来源、ID、名称和正整数时长，再给每项附加 `selection`。该令牌是完整搜索结果的 base64url payload 与进程内随机密钥生成的 HMAC-SHA256；`POST /api/downloads/music` 只接受包含 `selection` 的对象，以恒定时间比较签名。因此选择绑定实际结果，不靠再次搜索定位，服务重启后旧令牌失效，需要重新搜索。

```mermaid
sequenceDiagram
  participant Client as 客户端
  participant API as 下载 API
  participant Music as 音乐子进程
  participant DB as SQLite
  participant Worker as 下载 worker
  Client->>API: 搜索来源和关键词
  API->>Music: search
  Music-->>API: 曲目结果
  API-->>Client: 带签名的 selection
  Client->>API: 提交 selection
  API->>DB: 验签并写入 pending
  API->>Worker: 入队音乐任务
  Worker->>Music: download 无损音频
  Music-->>Worker: source.flac
  Worker->>Worker: ffmpeg 校验并归档
  Worker->>DB: 更新 completed
```

图示为音乐搜索到签名选择、共享队列和归档的主路径。

音乐任务以 `music:<source>` 和曲目 ID 去重，保存曲目元数据供 retry 使用，以直接网络模式进入同一个 `media_download` 队列，不经 yt-dlp 下载或缩略图步骤。Go 子进程优先请求 `hires`，再请求 `lossless`，要求原生 `fLaC` 文件头；下载时可从 `VIDHARBOR_KUGOU_COOKIE_FILE` 或 `VIDHARBOR_NETEASE_COOKIE_FILE` 读取 Cookie。上游请求限制在对应提供商域名并强制 HTTPS，签名媒体 URL 和凭据不写入任务数据库。随后 ffmpeg 完整解码检查时长（允许与搜索结果相差不超过一秒），复制原 FLAC 音频包并写标题、艺术家、专辑标签，不把有损音频转码冒充无损；任何步骤失败或取消均走正常 worker 失败或取消路径。

配置 `MUSIC_MOUNT_PATH` 时，音乐根必须可用、不是 `/`，且与视频下载根互不包含。创建时按本地日期固定 `YYYYMM`，以清理非法字符并规范化的 `艺术家 - 歌名.flac` 保存到该月共享目录；文件名超过 255 字节或目标已存在则失败，不覆盖。worker 硬链接唯一产物并记录文件身份（inode、创建时间、修改时间、大小）。读取和删除都检查月份路径及文件身份；删除只 unlink 该文件，不删除共享月份目录，也不删除外部替换的文件。retry 保留原月份和创建时间，并再次检查歌曲去重。不配置音乐挂载时则使用普通下载根的 `Music/<id>/` 布局。

## 持久化状态机与终态

`downloads.status` 的完整持久化集合为 `pending`、`downloading`、`running`、`completed`、`failed`、`canceled`、`interrupted`、`deleting`。当前 worker 从 `pending` 直接认领为 `running`；`downloading` 仍被 API 展示、取消、去重和启动恢复识别，以兼容既有记录。`completed` 可移动、流式读取或进入删除协议；三个失败终态只能由显式 retry 或删除离开，绝不自动重试或续传。

```mermaid
stateDiagram-v2
  [*] --> pending: explicit create or retry
  pending --> running: worker claims row
  pending --> canceled: user cancels queued task
  pending --> interrupted: restart recovery
  downloading --> canceled: user cancels
  downloading --> interrupted: restart recovery
  running --> completed: archive and DB update
  running --> failed: execution or archive failure
  running --> canceled: cancellation
  running --> interrupted: restart recovery
  failed --> pending: explicit retry
  canceled --> pending: explicit retry
  interrupted --> pending: explicit retry
  completed --> deleting: delete owner transition
  deleting --> completed: safe delete rollback
  deleting --> [*]: archive removed and row deleted
  failed --> [*]: row delete
  canceled --> [*]: row delete
  interrupted --> [*]: row delete
```

图示覆盖下载记录的全部持久化状态；`downloading` 是可恢复的兼容中间状态，而非当前 worker 写入的常规转换。

取消先在数据库把 `pending`、`running` 或 `downloading` 标为 `canceled`，清空速度和 ETA，并请求队列取消。队列中的任务会被移出；运行任务收到 `AbortSignal`，worker 在媒体、缩略图和归档循环之间检查取消。`retry` 仅允许 `failed`、`canceled`、`interrupted`：它清空输出、缩略图、大小、进度、退出码与时间戳，复位到 `pending` 后重新入队，并重新取得所需 Cookie；它不是恢复上一次 yt-dlp 进程。

服务启动时按普通和月度音乐布局分别清理已配置根中各记录对应的 `.vidharbor-tmp/<id>`；清理失败会阻止启动。然后将 `pending`、`downloading`、`running` 批量标为 `interrupted`，原因是服务在任务完成前重启。随后处理 `deleting` 恢复。因而重启不会自动重新排队、续传或重试，用户必须发起 retry。

## worker、临时目录与原子归档边界

`DownloadWorker.enqueue()` 将每个记录提交为 `media_download`；管理器按配置并发数 FIFO 排出媒体任务。`#run()` 用条件更新保证仅 `pending -> running` 的调用者可执行，并把 yt-dlp 的进度写入 `progress_percent`、`speed_text`、`eta_seconds`。普通任务以 `%(id)s.%(ext)s` 输出，视频号以分享短 ID 命名，避免 CDN URL 的签名查询串成为过长文件名。

工作文件位于 `<root>/.vidharbor-tmp/<id>`，普通下载的完成归档位于 `<root>/<targetSubdirectory>/<id>/`，无子目录时为 `<root>/<id>/`。每个下载 ID 独占最终目录，目录内可包含主媒体、缩略图及 yt-dlp 产生的其他产物；这也是移动和整目录删除的单位。

worker 的安全和完成顺序如下：

1. 创建临时根与 ID 目录后，以 `realpath`、目录类型和根包含关系验证；不接受落在根外的解析路径。
2. yt-dlp 返回 `after_move:filepath` 后，主路径必须是绝对路径且在任务目录内。任务目录必须非空，所有条目均为可读、非空普通文件，主文件必须有最终扩展名。
3. 普通平台会尽力取得一张缩略图；缩略图失败本身不使媒体任务失败，但取消会中断该可选步骤。
4. 普通布局创建最终 ID 目录并为每个已验证产物建立硬链接；月度音乐则链接单个文件到共享月份目录。删除临时目录，最后才以单条条件更新写入主路径、缩略图、大小、`progress = 100`、退出码和 `completed`。

在完成更新前，归档链接、临时目录清理或状态写入出现错误会回滚已创建链接、记录失败并尽量清理临时目录。若回滚/清理或持久化边界无法安全收敛，worker 报告运行时失败并取消其他被跟踪任务，而不是假装任务已完成。失败原因会经脱敏处理，避免代理 URL 泄漏。

## 移动、读取与进度观察

`GET /api/downloads/folders` 从数据库中最近使用的非空 `target_subdirectory` 返回最多 20 个值，不扫描磁盘。`POST /api/downloads/:id/move` 的 body 必须仅含 `targetSubdirectory`，其中 `null` 表示下载根。它仅接受 `completed` 且 `download_directory` 布局的记录，验证当前主文件父目录恰为预期 ID 归档目录，拒绝原文件夹和已存在的目标，然后 `rename` 整个目录并更新主文件、缩略图路径及子目录；若数据库更新没有命中，会尝试 rename 回滚。

该移动协议只有**进程内**串行化保证，没有跨进程锁。不要同时让外部文件管理器或第二个服务进程修改同一下载根；若要支持它们，必须先引入跨进程协调。

只有 `completed` 记录可经 `/:id/media`、`/:id/file`、`/:id/thumbnail` 读取。每次读取都用 `validateDownloadFile()` 重新证明路径在真实下载根和挂载根内，是可读普通文件；以 `O_NOFOLLOW` 打开后还核对打开前后 inode/dev，防止验证与打开之间的替换。`media` 内联，`file` 设置附件下载；二者和缩略图均支持 `Range`、`HEAD`、206 部分响应，非法范围返回 416 并带 `Content-Range`。客户端提前断开时会关闭读取流。

`GET /api/downloads/events` 是 SSE：先发送当前分页快照，随后每 10 秒比较同一列表快照，仅在变化时发送 `downloads` 事件。列表的 active 页包括 `pending`、`downloading`、`running`、`deleting`，failed 页合并 `failed`、`canceled`、`interrupted`。

## 删除与启动恢复

`failed`、`canceled`、`interrupted` 删除时仅删除数据库行。删除完成记录先取得持久化的 `deleting` 所有权；普通和旧布局使用隔离删除协议：先验证主媒体和 `download_directory` 的真实父目录，使用 `BEGIN IMMEDIATE` 赢得唯一的 `completed -> deleting` 转换；然后将整个 ID 归档目录（旧 `legacy_file` 布局则为单文件）移动到 `<root>/.vidharbor-delete/<id>` 隔离区，递归移除隔离内容，最后硬删除仍为 `deleting` 的行。并发的第二个 DELETE 不触碰文件，而得到 `DOWNLOAD_DELETE_IN_PROGRESS`。

普通和旧布局删除失败时，若能证明持久化主媒体仍是根内、非空普通文件，就将记录恢复为 `completed`；递归删除可能已经部分移除主媒体时，保留 `deleting`，避免把不完整归档宣称为完成。`recoverDeletingDownloads()` 在启动时逐行重放收敛：原归档存在则隔离后删除，隔离区存在则继续删除，两者都不存在则仅删除遗留行；只有 `ENOENT` 被当作不存在，其他 `realpath`/文件系统错误会失败关闭并留下 `deleting` 供下一次成功启动恢复。

路径约束与文件句柄防护的详细背景见 [安全与配置](../operations/security-and-configuration.md)，端点的请求/响应契约见 [HTTP API](../api/http-contract.md)。

## 聚焦验证

- `npm test -- --run test/integration/music.test.ts`：音乐搜索、签名选择、无损下载、月度归档及文件身份保护。
- `npm test -- --run test/integration/download-service.test.ts`：创建、去重、子目录、取消、重试与移动状态约束。
- `npm test -- --run test/integration/download-api.test.ts`：HTTP 请求体、文件夹、移动、SSE 和文件端点契约。
- `npm test -- --run test/integration/download-worker.test.ts`：归档顺序、进度、取消、真实路径检查、视频号边界与 worker 故障。
- `npm test -- --run test/integration/download-delete-recovery.test.ts`：隔离删除、部分递归删除、并发所有权及启动恢复。
- `npm test -- --run test/unit/filesystem.test.ts test/unit/file-stream.test.ts`：下载根/文件的 realpath 与句柄安全，以及流提前关闭。
