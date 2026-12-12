---
type: 运行时架构
title: 运行时架构与生命周期
description: 说明 VidHarbor 如何装配 SQLite、HTTP、下载 worker 和调度器，以及启动恢复、音乐子进程、运行期故障与关闭边界。
tags: [architecture, runtime, lifecycle]
verified:
  - by: openwiki/0.7.2
    at: 2026-12-12T18:21:15.904Z
sources:
  - id: openwiki-source-56dfc95c500bbf6763602ebf
    resource: repo://music/main.go
  - id: openwiki-source-03f3a0ca56d51da4cb46f7fa
    resource: repo://src/app.ts
  - id: openwiki-source-2b68006c6421e01c95988dcc
    resource: repo://src/config.ts
  - id: openwiki-source-1024408ddb785dac3ca76564
    resource: repo://src/download-worker.ts
  - id: openwiki-source-e4312bf909d6e54fe6594dfa
    resource: repo://src/music-archive.ts
  - id: openwiki-source-7449e12ebddc40090d1c1689
    resource: repo://src/music.ts
  - id: openwiki-source-720ac18d6392808c68f430c4
    resource: repo://src/runtime.ts
  - id: openwiki-source-087e7321e5f048dfb63dee60
    resource: repo://src/scheduler.ts
  - id: openwiki-source-d9b845a7425932c3767a237e
    resource: repo://src/server.ts
  - id: openwiki-source-3b39333881bf98480227668e
    resource: repo://src/yt-dlp-task-manager.ts
  - id: openwiki-source-6898b818e163a0bcdb42e56d
    resource: repo://test/integration/restart-recovery.test.ts
  - id: openwiki-source-2711fc1b02f8eb7572c265be
    resource: repo://test/integration/server-lifecycle.test.ts
generated: { by: "openwiki/0.7.2", at: "2026-12-12T18:21:15.904Z" }
---

# 运行时架构与生命周期

`src/server.ts` 的 `startServer()` 是进程的组合根：它创建并拥有 SQLite 连接、Cookie 存储、`YtDlpTaskManager`、`DownloadWorker`、`ChannelScheduler`、`RuntimeCoordinator` 与 HTTP server。`src/app.ts` 本身不启动监听器或后台工作；它接收这些已构造的依赖，装配 Express、`/api` 路由和页面路由。该划分使 HTTP 请求、调度触发的频道检查和下载 worker 共用同一数据库、Cookie 服务及 yt-dlp 任务管理器。

主要协调器运行在**单个 Node.js 进程内**；媒体操作另调用外部子进程，包括 yt-dlp、ffmpeg 和音乐辅助程序。SQLite 中的业务记录是可跨重启恢复的事实来源；任务管理器的队列、递增任务 ID、任务快照和 `RuntimeCoordinator` 所登记的 SSE `Response` 则仅存在于该进程内，重启后不会恢复。`activeServer` 还拒绝同一进程中同时启动第二个 `startServer()` 实例。

```mermaid
flowchart TD
  Config["loadConfig"] --> Checks["mount and executable checks"]
  Checks --> Cookies["CookieAuthorizationService initialize"]
  Cookies --> SQLite["open SQLite and migrate"]
  SQLite --> ChannelRecovery["recover channel syncs"]
  ChannelRecovery --> TempCleanup["clean known temporary task directories"]
  TempCleanup --> DownloadRecovery["recover downloads and deleting records"]
  DownloadRecovery --> Manager["YtDlpTaskManager"]
  Manager --> Worker["DownloadWorker"]
  Manager --> Scheduler["ChannelScheduler"]
  Worker --> Runtime["RuntimeCoordinator"]
  Scheduler --> Runtime
  Manager --> App["Express app and API router"]
  Worker --> App
  Runtime --> App
  App --> HTTP["HTTP listening"]
  SQLite -. "durable records" .-> ChannelRecovery
  SQLite -. "durable records" .-> DownloadRecovery
  Manager -. "process-local task snapshots" .-> App
  Runtime -. "process-local SSE responses" .-> App
```

图示为从启动检查、耐久状态恢复到 HTTP 监听的控制流；实线是进程内依赖，虚线区分 SQLite 的耐久记录与重启即消失的运行时快照和 SSE 注册。

## 配置、前置检查与 HTTP 装配

`loadConfig()` 从 `PORT`、`DATABASE_PATH` 与 `DOWNLOADS_MOUNT_PATH` 读取配置，默认分别为 `3000`、`/data/vidharbor.db` 和 `/downloads`；`PORT` 必须是 1–65535 的十进制安全整数。启动在打开数据库之前确认下载挂载是目录且具备读取、写入和进入权限，并实际执行 `yt-dlp --version`、`ffmpeg -version`。可选的 `MUSIC_MOUNT_PATH` 必须是绝对路径；设置后启动还会验证音乐根可用，且其真实路径不能是 `/`、视频下载根，或与视频下载根互为祖先。任一检查失败都会使 `startServer()` 拒绝，尚不会监听端口；未设置音乐根不阻止普通下载服务启动。

通过检查后，Cookie 存储初始化在数据库文件同级的 `cookies` 目录，而非下载挂载中。随后 `createApiRouter()` 将数据库、下载根、任务管理器、下载队列、运行时协调器和 Cookie 服务显式注入各路由；`createApp()` 对 `/api` 强制 JSON 响应、同源写请求与对应的 JSON 或 cookie 二进制请求体，再挂载 API 错误处理和 EJS 页面路由。HTTP 契约见 [HTTP API](../api/http-contract.md)，容器变量和挂载语义见[安全与配置](../operations/security-and-configuration.md)。

## 启动恢复：先收敛耐久状态，再接受工作

迁移完成后，启动严格在创建 worker、调度器和 HTTP 监听器**之前**进行恢复，因而外部请求或定时任务不会观察到半恢复的数据库：

1. `recoverInterruptedChannelSyncs()` 将遗留的 initial sync 或 scheduled check 收敛为已失败的可重试/已完成记录。
2. 服务按归档布局分别读取普通下载及月度音乐下载的记录 ID，并在已配置的相应挂载内只删除 `.vidharbor-tmp/<id>` 同名任务目录；未知 ID 保留。清理会解析真实路径，拒绝临时根逃离下载根、非目录和任务目录符号链接。任何清理失败都会终止启动，避免随后把记录改成已恢复而残留不可信的工作目录。
3. 对启动时仍为 `pending`、`downloading` 或 `running` 的下载，事务性更新为 `interrupted`，清空瞬态速度/ETA，并写入重启中断原因；终态记录不改变。之后 `recoverDeletingDownloads()` 收敛删除中的下载。
4. 仅在上述步骤成功后，读取 SQLite `settings.download_concurrency`，创建任务管理器和下载 worker，启动频道调度器，最后开始 HTTP 监听。

这一定序也解释了持久化与内存状态的差异：数据库中的下载、频道检查及设置能在下一次启动被收敛；上一进程的 yt-dlp 队列及其 `/api/yt-dlp/tasks` 快照不可恢复，新管理器从空快照和任务 ID `1` 开始。下载状态的更多含义见[下载工作流](../downloads/workflow.md)，数据库模式和事务边界见[持久化](persistence.md)，频道检查的业务流见[频道工作流](../channels/workflow.md)。

`download_concurrency` 在构造 `YtDlpTaskManager` 时只读取一次，且必须是正安全整数。修改设置会持久化新值，但不会改变已创建管理器的并发上限；必须重启才生效。管理器将 `media_download` 排入受该上限约束的队列，其他 yt-dlp 任务直接异步启动；所有任务快照仅供当前进程查询。

## 音乐子进程边界

音乐搜索和下载使用 `dist/vidharbor-music`，它是每次执行一个命令的 Go 子进程，并非常驻服务，也不属于启动时检查的两个可执行文件。`searchMusic()` 限定来源为 `kugou` 或 `netease`，验证查询及返回的曲目信息，搜索超时为 20 秒。搜索结果的 selection 由进程内随机密钥签名，绑定原始结果；重启后旧 selection 必须重新搜索。

```mermaid
sequenceDiagram
  participant Client as 客户端
  participant Node as Node 服务
  participant Manager as 任务管理器与 worker
  participant Music as 音乐子进程
  participant FF as ffmpeg
  Client->>Node: 搜索音乐
  Node->>Music: search
  Music-->>Node: 曲目 JSON
  Node-->>Client: 签名 selection
  Client->>Node: 提交 selection
  Node->>Manager: 排队下载
  Manager->>Music: download 到临时目录
  Music-->>Manager: source.flac
  Manager->>FF: 校验时长并复制 FLAC 音频
  FF-->>Manager: 带标签的 FLAC
  Manager->>Manager: 校验并归档到月份目录
```
图示音乐搜索与下载分别启动子进程，下载则由共享 worker 管理并归档。

下载使用 worker 的任务取消信号，音乐子进程限时 300 秒，后续 ffmpeg 限时 120 秒；取消被转换为任务取消错误。Go 程序先尝试 `hires`、再尝试 `lossless`，要求原生 FLAC 签名；ffmpeg 完整解码核对时长，同时复制而非重新编码音频并写入标签，成功后删除 `source.flac`。worker 验证产物后放入音乐根的月份目录，已有目标不会被覆盖。辅助程序只在下载时按来源读取可选的 `VIDHARBOR_KUGOU_COOKIE_FILE` 或 `VIDHARBOR_NETEASE_COOKIE_FILE`；其网络传输限制到相应提供商并强制 HTTPS，错误输出不泄露上游凭据或签名 URL。

## 后台所有权、故障升级与停止

`YtDlpTaskManager` 是 yt-dlp 任务及取消的所有者，`DownloadWorker` 用它执行持久下载队列，`ChannelScheduler` 每 60 秒检查已完成首次同步且到期、未暂停的频道，并避免同一频道检查重叠。调度的频道检查与 HTTP 发起的任务共享同一管理器，因此接受相同的停止与取消边界。调度器等待已启动检查结束；管理器停止时拒绝新任务、取消排队及运行任务并等待其结算。

`RunningServer.failure` 是致命运行时故障的出口。worker 的边界故障、调度 tick 中未被记录为业务失败或取消的异常，以及 HTTP server 的运行期 `error` 都经 `RuntimeCoordinator` 的报告函数使该 Promise 拒绝。启动时从 `proxies` 读取代理 URL，故障消息和任务快照中的失败原因先经脱敏处理；`main()` 记录 `runtime_failed`、设置失败退出码并调用 `stop()`。相对地，已记录的 `CHANNEL_FETCH_FAILED`、`CHANNEL_METADATA_INVALID` 和 yt-dlp 取消不会使调度器升级为进程故障。

`stop()` 是幂等的：重复调用返回同一个 Promise。关闭顺序为：

1. 移除 HTTP 运行期错误监听，同时开始停止调度器和取消任务管理器中的任务；两者并发等待，以便不让调度器的在途检查阻碍任务取消。
2. 记录调度已停止，结束 `RuntimeCoordinator` 登记的下载 SSE 流，再关闭 HTTP listener。
3. 等待调度器与任务管理器边界、再等待下载 worker 空闲，最后关闭 SQLite。

因此数据库不会先于可能写入状态的 worker 或任务回调关闭，且 SSE 长连接不会阻塞 HTTP 关闭。若启动中任一步失败，`startServer()` 使用相同的停止资源策略清理已创建对象，并将清理错误与主错误合并为 `AggregateError`；关闭阶段的多个错误同样汇聚后抛出。`SIGTERM`、`SIGINT` 和 `failure` 都走 `stop()` 路径。

## 变更与验证要点

- 要添加后台工作者，应在 `startServer()` 明确创建其依赖、接入故障上报，并在数据库关闭前纳入停止等待；不要让它持有跨关闭边界的未等待写入。
- 要增加可恢复状态，先定义 SQLite 的恢复收敛规则，再决定对应的内存快照是否故意丢弃；恢复必须继续位于 HTTP 监听之前。
- `test/integration/server-lifecycle.test.ts` 覆盖依赖检查、生命周期事件顺序、同进程单实例、恢复失败不监听、并发设置重启生效、运行期故障脱敏、SSE 关闭与取消/数据库关闭顺序。`test/integration/restart-recovery.test.ts` 具体验证频道与下载记录的重启收敛、事务回滚以及临时目录的边界安全。

构建和发布入口见[构建与发布](../operations/build-and-release.md)，yt-dlp 与频道调度的运行时细节见[yt-dlp 与调度](../runtime/yt-dlp-and-scheduling.md)。
