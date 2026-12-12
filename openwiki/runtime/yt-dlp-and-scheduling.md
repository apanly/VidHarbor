---
type: 运行时子系统
title: yt-dlp 任务管理与频道调度
description: 说明 yt-dlp 子进程包装、任务准入与下载并发、取消及错误脱敏，以及按分钟执行的频道检查调度。任务快照是进程本地可观测数据，重启后不会保留。
tags: [yt-dlp, scheduler, task-management, channel]
verified:
  - by: openwiki/0.7.2
    at: 2026-12-12T18:21:15.904Z
sources:
  - id: openwiki-source-1024408ddb785dac3ca76564
    resource: repo://src/download-worker.ts
  - id: openwiki-source-087e7321e5f048dfb63dee60
    resource: repo://src/scheduler.ts
  - id: openwiki-source-d9b845a7425932c3767a237e
    resource: repo://src/server.ts
  - id: openwiki-source-3ee67290e11ade256184790c
    resource: repo://src/services/channel.ts
  - id: openwiki-source-3b39333881bf98480227668e
    resource: repo://src/yt-dlp-task-manager.ts
  - id: openwiki-source-620a4f827375bcdb314ea158
    resource: repo://src/yt-dlp.ts
  - id: openwiki-source-2711fc1b02f8eb7572c265be
    resource: repo://test/integration/server-lifecycle.test.ts
  - id: openwiki-source-d5ed71e0565160100f3f2637
    resource: repo://test/integration/yt-dlp-tasks-api.test.ts
generated: { by: "openwiki/0.7.2", at: "2026-12-12T18:21:15.904Z" }
---

# yt-dlp 任务管理与频道调度

`YtDlpTaskManager` 是应用内 yt-dlp 操作的统一运行时边界：它为工作分配任务 ID、公开状态快照、传递取消信号，并只对媒体下载施加并发限制。频道初始同步、手动检查和定时检查都经由该管理器调用相同的 yt-dlp 包装层；[`ChannelScheduler`](../channels/workflow.md) 则决定何时提交定时检查。下载的持久化工作流另见[下载工作流](../downloads/workflow.md)，服务启动与关闭的整体顺序见[架构概览](../architecture/overview.md)。

## 任务准入、状态与可观测性

支持的固定任务类型是 `media_download`、`metadata_probe`、`channel_initial_sync`、`channel_manual_check` 和 `channel_scheduled_check`。提交必须恰有 `type` 与 `execute` 两个字段；管理器拒绝未知类型或附加字段。每次提交立即创建一个 ID 递增的快照，初态为 `queued`，并返回 `{ id, result }`：`result` 保留业务结果或原始错误，快照不暴露它们。

```mermaid
stateDiagram-v2
    [*] --> queued: submit
    queued --> running: starts
    queued --> canceled: cancel before start
    running --> succeeded: execute resolves
    running --> failed: execute rejects
    running --> canceled: cancellation error
    running --> canceled: cancel requested then resolves
    succeeded --> [*]
    failed --> [*]
    canceled --> [*]
```

上图展示任务管理器的状态转换；终态快照仍保留在当前进程内。

`media_download` 进入 FIFO 下载队列，只有运行中的下载数小于构造时给定的正整数 `downloadConcurrency` 才会开始。其余四类任务在 microtask 中直接开始，因而**不占用也不受限于**媒体下载槽位。一个运行中的下载结束后释放槽位并继续 drain 队列。

运行时在启动阶段从数据库读取下载并发设置，并据此构造唯一管理器；此值是构造参数，设置在运行期间不会改变已运行管理器的容量。任务快照存于管理器的内存 `Map`，按 ID 升序返回；任务 ID 从每个新进程的 1 开始，所有进行中、已完成和失败的快照/历史都会在进程重启时消失。这与数据库中下载记录的重启恢复是不同的持久化边界。

`GET /api/yt-dlp/tasks` 提供该进程的只读快照。每项仅包含 `id`、`type`、`status`、`createdAt`、`startedAt`、`finishedAt` 与 `failureReason`，不包含 URL、代理、命令参数、控制器、进程句柄或业务结果；路由没有取消、重试或其他写操作。失败任务的 `failureReason` 经注入的脱敏函数处理，因此 API 与运维日志不应泄露代理凭据。

## 取消、停机与下载 worker 的关系

取消排队任务会将其从下载队列移除并直接转为 `canceled`；取消运行任务会触发其 `AbortController`，并等待执行函数实际收敛。取消幂等地等待同一任务；若取消等待期间任务实际以非取消错误失败，调用者会收到该错误。`stop()` 阻止后续提交、取消全部活动任务并等待收敛，取消等待出现异常时以 `AggregateError` 报告。

下载 worker 将每个下载记录映射到一个 `media_download` 任务，因此下载取消会委托给任务管理器。worker 将尚未开始而被取消的数据库下载标为 `canceled`；已经开始的任务自行持久化完成、失败或取消状态。持久化、清理或回滚等边界故障会使 worker 进入失败状态、拒绝后续入队并取消其他已跟踪任务；服务器订阅其 `failure` 并上报运行时故障。

启动恢复由服务器协调，而不是由 worker 构造函数执行：迁移及频道同步恢复后，服务器按归档布局分别在下载和音乐挂载点清理**所有已知下载 ID** 的临时目录，不仅是未完成记录；未知 ID 的目录不在清理范围内。清理检查真实路径并拒绝符号链接逃逸，失败时启动中止，不对外监听。随后事务性地把原先处于 `pending`、`downloading` 或 `running` 的下载标记为 `interrupted`，再恢复正在删除的下载；恢复失败同样阻止启动。之后才创建管理器和 worker、启动调度器并监听 HTTP，不会自动重新入队中断的下载。

```mermaid
flowchart TD
    M["迁移数据库并恢复频道同步"] --> C["清理已知下载的临时目录"]
    C --> R["恢复中断下载与删除操作"]
    R --> W["创建任务管理器与下载 worker"]
    W --> S["启动频道调度器"]
    S --> H["启动 HTTP 监听"]
    H --> Q["停机时同时发起调度器和管理器停止"]
    Q --> I["关闭事件流和 HTTP"]
    I --> A["等待停止操作与 worker 空闲"]
    A --> D["关闭数据库"]
```

上图展示正常启动和停机的协调顺序；恢复中的任一错误会进入启动失败清理路径。

停机时 `scheduler.stop()` 与 `taskManager.stop()` 先并行发起，而不是等待调度器完成后才取消任务；随后关闭下载事件流和 HTTP，等待两者及 worker 收敛，再关闭数据库。`stop()` 的调用可复用同一个 promise；停机错误会聚合报告。启动失败也会停止已创建的组件、等待 worker 并关闭数据库。

## yt-dlp 子进程包装

`src/yt-dlp.ts` 是实际执行边界。它以 `spawn` 启动 `yt-dlp`，使用 `shell: false`，并以 `detached: true` 建立进程组；超时、无输出、取消或 stdout/stderr 行回调异常时会向整个进程组发送 `SIGKILL`，避免子孙进程遗留。所有调用都附加 `--ignore-config`、`--js-runtimes node` 和 30 秒 `--socket-timeout`，可按调用传递 `--proxy` 与 `--cookies`。

| 操作 | 关键参数与完成条件 | 时间限制 |
| --- | --- | --- |
| `fetchChannelEntries` | `--dump-json`；可选 `--flat-playlist`，或 `--dateafter` 加 `--break-on-reject`；允许日期过滤导致的退出码 101 | 整个进程最多 15 分钟 |
| `fetchVideoMetadata` | `--dump-json --no-playlist`；必须解析出恰好一个 JSON 值 | 整个进程最多 15 分钟 |
| `downloadMedia` | `--no-playlist`、格式选择、逐行进度模板及 `--print after_move:filepath`；必须恰有一个最终路径 | 连续 15 分钟没有 stdout 或 stderr 输出即失败 |
| `downloadThumbnail` | `--no-playlist --skip-download --write-thumbnail` | 整个进程最多 15 分钟 |

媒体下载从带有 `vidharbor-progress:` 前缀的输出行解析百分比、速度文本和 ETA，并把其它 stdout 行视为 `after_move` 文件路径。高级下载选项可选择音频/视频格式、分辨率排序、重编码、字幕、章节拆分和时间范围。worker 随后验证报告路径及目录内工件都位于该下载任务目录、是可读非空常规文件，才归档为下载结果。

错误输出最多保留 8 KiB；所有由包装器构造的进程错误都会调用 `redactStderr` 隐藏代理 URL。若捕获被截断，还会移除可能位于截断边界的代理凭据。任务管理器会再次对失败原因调用其运行时注入的脱敏器，形成面向任务 API 的第二道边界。Cookie 文件路径和代理 URL 仅作为子进程参数传入，不会出现在任务快照中；相关运行配置见[安全与配置](../operations/security-and-configuration.md)。

## 每分钟频道调度

服务器创建 `ChannelScheduler` 后调用 `start()`，它每 60 秒触发一次 `tick()`；不会在启动时立即补跑一次。每个 tick 从数据库加载 `initial_sync_status = 'succeeded'` 的频道及全局设置，按频道 ID 处理。检查间隔优先使用频道的 `check_interval_minutes`，否则使用全局间隔。

```mermaid
flowchart TD
    T["tick obtains one start time"] --> L["load initially synchronized channels"]
    L --> R{"channel already running"}
    R -- "yes" --> Skip["skip channel"]
    R -- "no" --> P{"not paused and interval valid"}
    P -- "no" --> Skip
    P -- "yes" --> D{"due at tick time"}
    D -- "no" --> Skip
    D -- "yes" --> S["submit scheduled channel check"]
    S --> W["track promise by channel ID"]
    W --> A["settle all checks"]
    A --> F{"unexpected rejection"}
    F -- "yes" --> E["report aggregate failure"]
    F -- "no" --> Done["tick completes"]
```

上图展示一次 tick 的决策：不同频道可并发检查，但 `#runningChecks` 保证同一频道在任意时刻最多一个检查。

暂停频道永不执行；缺少间隔、没有初始同步时间或有无效时间戳属于异常数据并使 tick 失败。若存在 `next_check_at`，到期判断直接比较它与本次 tick 的时间；否则从 `last_check_started_at`（再回退到 `initial_synced_at`）加上间隔分钟数计算。提交检查时传递同一个 tick 的开始时间副本，检查 promise 在 finally 中从去重表删除。`stop()` 清除定时器后等待已经开始的检查完成，但不主动取消它们；服务器停机时由任务管理器的 `stop()` 负责中止底层任务。

`checkScheduledChannel()` 以 `channel_scheduled_check` 类型提交 `executeChannelCheck()`。该服务先记录检查开始，随后通过管理器操作获取频道条目、按需探测视频元数据，并将成功或失败写回频道/检查记录。抓取失败或元数据无效会先持久化为 `CHANNEL_FETCH_FAILED` 或 `CHANNEL_METADATA_INVALID`；调度器将这两种已记录业务失败和 yt-dlp 取消视为已经收敛。其他拒绝聚合后交给服务器的运行时故障上报器，可能使运行时进入失败/关闭路径。

## 测试与变更要点

- `test/integration/server-lifecycle.test.ts` 验证启动恢复与组件顺序、清理所有已知下载目录、拒绝越界临时目录及恢复失败时不监听。
- `test/unit/yt-dlp-task-manager.test.ts` 验证下载 FIFO/并发、非下载任务不占下载槽、状态转换、取消、停止和失败原因脱敏。
- `test/integration/yt-dlp-tasks-api.test.ts` 验证快照 API 的固定字段、全部任务类型/状态、敏感信息与业务结果不泄露，以及 API 是只读的。
- `test/integration/yt-dlp.test.ts` 覆盖进程参数、JSON 与进度解析、超时/中止和 stderr 处理。
- `test/unit/scheduler.test.ts` 覆盖到期计算、暂停、同频道去重、停止等待和错误分类。

修改此区域时，应保留三个边界：只有 `media_download` 消耗下载并发；任务历史不是持久化审计记录；调度器只负责选择与等待频道检查，底层 yt-dlp 的取消和进程组终止仍由任务管理器/包装器负责。
