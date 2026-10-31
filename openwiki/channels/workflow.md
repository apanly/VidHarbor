---
type: 业务工作流
title: Channel Subscription, Sync, and Notification Workflow
description: 说明 YouTube 与 Bilibili 频道的订阅、首次历史同步、手动和定时发现、去重通知、暂停恢复及重启恢复机制。频道发现只写入元数据和通知，绝不下载视频。
tags: [channels, youtube, bilibili, notifications, scheduler]
verified:
  - by: openwiki/0.7.2
    at: 2026-10-31T15:11:20.586Z
sources:
  - id: openwiki-source-d3bb39f27466b8fc153508d8
    resource: repo://src/bilibili.ts
  - id: openwiki-source-606382333489e2d67815700e
    resource: repo://src/routes/channels.ts
  - id: openwiki-source-d57ff1d68e393c81c482a768
    resource: repo://src/routes/notifications.ts
  - id: openwiki-source-087e7321e5f048dfb63dee60
    resource: repo://src/scheduler.ts
  - id: openwiki-source-d9b845a7425932c3767a237e
    resource: repo://src/server.ts
  - id: openwiki-source-5b2b0fd26a050bc0d88458a2
    resource: repo://src/services/channel-metadata.ts
  - id: openwiki-source-30b29e09c247a46e3af71dab
    resource: repo://src/services/channel-recover.ts
  - id: openwiki-source-3ee67290e11ade256184790c
    resource: repo://src/services/channel.ts
  - id: openwiki-source-2096a558b69bd35d3ad3a8ce
    resource: repo://src/services/notification.ts
  - id: openwiki-source-695c4a84a0ac887d97373db0
    resource: repo://src/youtube.ts
generated: { by: "openwiki/0.7.2", at: "2026-10-31T15:11:20.586Z" }
---

# Channel Subscription, Sync, and Notification Workflow

频道域将**订阅建立基线**和**之后发现新视频**分开处理。`src/services/channel.ts` 是状态转换和持久化边界；路由只校验 HTTP 输入并调用服务；所有远程枚举和详情探测经 `YtDlpTaskManager` 执行。发现的产物是 `videos`、`channel_checks` 和（仅新视频的）`notifications`，不是下载任务。用户若要下载频道视频，须在详情页另行发起下载，见[下载工作流](../downloads/workflow.md)。

## 三条不可变规则

1. **发现绝不下载。** 无论首次同步、手动检查还是调度检查，都仅调用 yt-dlp 取得 JSON 元数据和写入数据库；没有创建下载记录的路径。
2. **首次历史同步绝不通知。** 历史条目以 `discovery_kind = 'historical'` 写入，初始检查的 `new_video_count` 固定为 0，且不插入通知。
3. **仅后续检查中数据库未见的平台视频 ID 才通知。** 检查按 `(platform, platform_video_id)` 查重；只有此前不存在的 ID 才以 `discovery_kind = 'new'` 插入视频和一条通知，并计入 `new_video_count`。

## 生命周期与入口

创建 `POST /channels` 只保存处于 `pending` 的频道；实际建立历史基线由 `POST /channels/:id/initial-sync`（`historyMonths` 只能是 1、3、6、12）异步接受，立即返回 `202`。该请求在提交任务前，以事务把状态从 `pending` 或 `failed` 改为 `syncing` 并创建 `kind = 'initial'` 的检查记录。因此运行中和已成功的首次同步不可重入，失败后可以重试。

```mermaid
stateDiagram-v2
  [*] --> Pending: create channel
  Pending --> Syncing: initial sync accepted
  Failed --> Syncing: retry initial sync
  Syncing --> Succeeded: baseline persisted
  Syncing --> Failed: fetch metadata or persistence error
  Succeeded --> Checking: manual or scheduled check
  Checking --> Succeeded: check completed
  Succeeded --> Paused: pause
  Paused --> Succeeded: resume and reschedule
  Failed --> [*]: delete if safe
  Succeeded --> [*]: delete if safe
```

图示展示首次同步状态与可调度状态；`Paused` 是已成功频道的调度门控，暂停不会改写首次同步成功状态。

`POST /channels/:id/check` 是人工检查入口，也返回 `202`，但路由等待 `checkChannel()` 完成后才返回结果。调度器每分钟 tick 一次，只挑选首次同步已成功、未暂停且已到 `next_check_at` 的频道；每个频道 ID 在调度器内有 `runningChecks` 互斥，避免重叠调度。频道自己的 `checkIntervalMinutes` 优先于全局 `settings.global_check_interval_minutes`；完成或恢复时据有效间隔重算下一次时间。调度、yt-dlp 队列及停止语义见[yt-dlp 与调度](../runtime/yt-dlp-and-scheduling.md)。

## 支持的源与订阅校验

| 平台 | 接受的频道 URL | 枚举 URL / extractor | 身份约束 |
| --- | --- | --- | --- |
| YouTube | 精确的 `https://www.youtube.com/channel/...` 或 `https://www.youtube.com/@...` | 原 URL 加 `/videos`，`YoutubeTab` | 从条目学习并固定 `channel_id`；后续条目必须匹配 |
| Bilibili | 精确的 `https://space.bilibili.com/<非零数字 UID>` | 原 URL 加 `/video`，`BilibiliSpaceVideo` 且 `--flat-playlist` | URL 中 UID 就是频道 ID；详情 `uploader_id` 必须匹配 |

保存时还会验证自定义名（NFC、非空、无路径分隔符、最多 80 字符/255 UTF-8 字节），并以小写键保证唯一；原始源 URL 也不能重复。代理 ID 必须存在。可选 `authorizationPlatform` 必须等于频道平台，且 HTTP 创建/更新路由会先确认相应平台的 Cookie 文件已经配置；Cookie、代理和秘密管理见[安全与配置](../operations/security-and-configuration.md)。

## 发现与元数据归一化

首次同步使用所选历史窗口；手动和定时检查都只查看从检查开始日往前一个月到当天的范围。yt-dlp 的枚举和单视频详情请求都携带频道选择的代理和同平台 Cookie（若选择了授权）。空频道是合法结果。

```mermaid
flowchart TD
  Trigger["首次同步或后续检查"] --> Fetch["yt-dlp 枚举频道"]
  Fetch --> Platform{"平台"}
  Platform -->|YouTube| YT["验证 channel_id 和扁平条目"]
  YT --> NeedDetail{"有 upload_date"}
  NeedDetail -->|否| YTDetail["探测单视频详情"]
  NeedDetail -->|是| Normalize["归一化并筛选日期"]
  YTDetail --> Normalize
  Platform -->|Bilibili| BL["跳过合集并探测每个普通视频"]
  BL --> BCheck["验证 uploader_id 和日期"]
  BCheck --> Normalize
  Normalize --> Valid{"全批元数据有效"}
  Valid -->|否| Fail["记录失败且不写部分结果"]
  Valid -->|是| Initial{"首次同步"}
  Initial -->|是| History["写入 historical 视频"]
  Initial -->|否| Dedup["按平台视频 ID 去重"]
  Dedup --> New["仅未见 ID 写 new 视频和通知"]
```

图示说明元数据先整体准备、验证和筛选，随后才落库；该流程只做发现，不下载媒体。

YouTube 条目要求合法且一致的 `channel_id`，视频 ID 不重复。列表条目缺 `upload_date` 时会以其规范视频 URL 探测详情，且详情 `channel_id` 必须与列表一致。详情必须是 `Youtube`、规范 watch URL、非直播 `not_live`，并有有效标题和日期；时长和缩略图若提供也必须有效。

Bilibili 扁平空间列表中的 `BilibiliCollectionList` 合集项被跳过，普通项必须是规范 BV URL。每个普通视频都会获取详情，要求 `BiliBili` extractor、与枚举项一致的 ID/URL、匹配空间 UID 的 `uploader_id`、有效标题及日期。列表按时间倒序处理，遇到早于窗口的详情即停止。两种平台都拒绝重复视频 ID、不一致归属或无效元数据；准备阶段的错误会令整次检查失败，而非留下部分写入。

## 基线、去重与通知写入

首次同步完成时，在一个立即事务中：防止已解析的平台频道 ID 与其他订阅重复，写入平台频道 ID，设为 `succeeded`，保存窗口内视频，并设定 `initial_synced_at` 和 `next_check_at`。历史视频没有通知。YouTube 的频道 ID 可在非空返回中发现；Bilibili 的 UID 来自订阅 URL，因此即使空结果也能建立频道身份。

后续检查先写入一个 `scheduled` 检查行和频道的 `last_check_started_at`，再执行网络工作。完成时以事务执行以下原子结果：若频道还没有平台频道 ID，则从首个条目补齐且检查跨频道重复；跳过全库已有的 `(platform, platform_video_id)`；为剩余条目写入 `new` 视频和每视频唯一通知；最后将检查结果写为 `success`（有新增）或 `no_updates`（无新增），并更新 `next_check_at`。因此窗口内的旧条目、重叠窗口和重复执行都不会再次提醒。

通知 API 不触发发现：`GET /notifications` 分页返回关联频道和视频以及全局未读数；`POST /notifications/:id/read`、`POST /notifications/read` 和 `POST /notifications/read-all` 分别标记单条、指定集合和所有未读项。批量标记先验证非空且无重复的 ID，并在事务中确认所有 ID 存在，所以不会发生半批成功；`read-all` 更新所有未读记录，不受列表分页影响。

## 暂停、删除与恢复

`POST /channels/:id/pause` 只记录 `paused_at`，调度器据此跳过频道；`resume` 清除该值，并从恢复时刻加有效间隔设定 `next_check_at`。手动检查服务只要求首次同步已成功，暂停状态并不阻止它。

删除前，频道不得有下载记录，也不得有 `finished_at IS NULL` 的检查；满足条件时在事务中依次删除关联通知、检查、视频和频道。这样不会破坏下载审计或与正在运行的检查竞争。

获取、元数据或完成写入出错时，检查记录会标记 `failed`，后续检查还会将频道的 `last_check_result`/`last_check_error` 标为失败；失败原因会脱敏代理 URL。服务启动在迁移后调用 `recoverInterruptedChannelSyncs()`：未结束的 scheduled 检查和关联频道会被标为因重启中断的失败，未结束的 initial 检查同样失败，并把仍为 `syncing` 的频道改回可重试的 `failed`。

## 可观察接口与验证重点

频道详情可通过 `GET /channels/:id` 读取首次同步状态、有效间隔、暂停时间、未读数和最后一次检查；`GET /channels/:id/videos` 可分页/按标题查询发现的视频，`GET /channels/:id/checks` 提供检查历史。`GET /channels/updates` 只列出最后检查结果为 `success` 的频道。

以下测试覆盖本页最重要的边界：

- `npm test -- --run test/integration/channel-initial-sync.test.ts`：历史范围、Bilibili 合集过滤、详情补全、失败、Cookie/代理和历史无通知。
- `npm test -- --run test/integration/channel-scheduled-check.test.ts`：一月发现窗口、跨检查去重、新通知、调度到期/暂停和失败脱敏。
- `npm test -- --run test/integration/channel-notification-api.test.ts`：通知路由、分页、未读计数和已读操作的原子性。
- `npm test -- --run test/unit/youtube.test.ts test/unit/bilibili.test.ts`：URL 限制及平台元数据的规范化/拒绝条件。

持久化表及关联约束见[持久化架构](../architecture/persistence.md)。
