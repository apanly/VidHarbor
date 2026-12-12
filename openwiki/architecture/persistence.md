---
type: 持久化架构
title: SQLite 模式、事务与恢复
description: 说明 VidHarbor 如何以 SQLite 保存设置、频道、视频、通知、下载和代理，以及迁移校验、原子状态转换与重启恢复的不变量。
tags: [database, persistence, sqlite, recovery]
verified:
  - by: openwiki/0.7.2
    at: 2026-12-12T18:21:15.904Z
sources:
  - id: openwiki-source-a7fb1a1bec2cf34a21c27bdf
    resource: repo://src/db/client.ts
  - id: openwiki-source-dcca8ac8113eb87a67aff665
    resource: repo://src/db/migrate.ts
  - id: openwiki-source-9aaabb19aeb9296dca6cf7cc
    resource: repo://src/db/migrations/001-initial.sql
  - id: openwiki-source-04cd195c8124827453d22bb4
    resource: repo://src/db/migrations/006-bilibili-channels.sql
  - id: openwiki-source-0066f42aa931adb468bf6899
    resource: repo://src/db/migrations/008-download-deleting-status.sql
  - id: openwiki-source-c5aa48ca558371fbd1948880
    resource: repo://src/db/migrations/009-monthly-music.sql
  - id: openwiki-source-edce1445d086cc89f2734553
    resource: repo://src/db/migrations/010-proxy-rules.sql
  - id: openwiki-source-1024408ddb785dac3ca76564
    resource: repo://src/download-worker.ts
  - id: openwiki-source-e4312bf909d6e54fe6594dfa
    resource: repo://src/music-archive.ts
  - id: openwiki-source-d9b845a7425932c3767a237e
    resource: repo://src/server.ts
  - id: openwiki-source-30b29e09c247a46e3af71dab
    resource: repo://src/services/channel-recover.ts
  - id: openwiki-source-3ee67290e11ade256184790c
    resource: repo://src/services/channel.ts
  - id: openwiki-source-71e51fdd587e66e3fc3f092c
    resource: repo://src/services/download.ts
  - id: openwiki-source-e3aedda8c3b8516f982b8dfb
    resource: repo://src/services/proxy-rules.ts
  - id: openwiki-source-8476206c3278895192cbf78f
    resource: repo://test/integration/database.test.ts
  - id: openwiki-source-6898b818e163a0bcdb42e56d
    resource: repo://test/integration/restart-recovery.test.ts
generated: { by: "openwiki/0.7.2", at: "2026-12-12T18:21:15.904Z" }
---

# SQLite 模式、事务与恢复

SQLite 是业务记录和下载状态的耐久边界：`src/db/client.ts` 以 `better-sqlite3` 打开数据库连接，并对每个连接启用 `foreign_keys = ON`、WAL 与 5 秒 `busy_timeout`。文件归档本身在下载根目录；数据库的 `output_path`、状态与元数据将其纳入可恢复的业务模型。进程内的 yt-dlp 队列和任务跟踪不耐久，因此启动流程必须先迁移并恢复，再启动 worker 和调度器。

频道检查的业务流程见[频道工作流](../channels/workflow.md)，下载执行、路径验证及 HTTP 语义见[下载创建、归档与删除](../downloads/workflow.md)。

## 数据模型

```mermaid
erDiagram
  SETTINGS ||--o{ CHANNELS : provides_defaults
  PROXIES ||--o{ CHANNELS : selected_by
  PROXIES o|--o{ PROXY_RULES : routes_through
  CHANNELS ||--o{ VIDEOS : contains
  VIDEOS ||--o| NOTIFICATIONS : creates
  CHANNELS ||--o{ CHANNEL_CHECKS : records
  CHANNELS ||--o{ DOWNLOADS : source_for
  VIDEOS ||--o{ DOWNLOADS : source_for
```

图示为最终迁移模式中的主要引用关系；`settings` 是逻辑单例而非频道的物理外键。

- `settings` 的主键受 `id = 1` 约束。首次迁移插入全局检查间隔 `60` 分钟和下载并发度 `1`；频道有效检查间隔以 `COALESCE(channel override, global)` 取得。
- `channels` 保存平台、提取器、URL、大小写归一后的唯一自定义名、可选代理、Cookie 授权平台、暂停与检查时间。已完成首次同步的频道有平台频道 ID 和 `initial_synced_at`；`pending`、`syncing`、`failed` 的首次同步记录则没有这些值，并分别由状态约束其错误字段。
- `videos` 以 `(platform, platform_video_id)` 全局唯一，并关联一个频道。首次同步写入 `historical` 视频；后续检查只为尚不存在的平台视频 ID 写 `new` 视频，并为每条新视频创建一条 `notifications` 记录。`notifications.video_id` 唯一，故每个视频至多一个通知。
- `channel_checks` 是 initial 或 scheduled 检查的审计记录；其频道引用在删除时置空，保留历史。频道、视频和下载等其余关联使用 `ON DELETE RESTRICT`，避免默默删除仍被引用的实体；代理名也唯一。
- `downloads` 既可为关联频道视频的 `channel` 来源，也可为不带频道/视频引用的 `direct` 来源。它保存平台视频标识、网络模式、代理名称和 URL 快照、目标目录及直连高级选项。下载代理快照使后续代理编辑不会改变已创建或重试的任务。

下载记录还保存主媒体/缩略图路径、字节数和归档布局。普通新任务使用 `download_directory`，归档目录为下载根下的 `<targetSubdirectory>/<id>/`（未指定子目录时为 `<id>/`）；`legacy_file` 仍用于升级而来的单文件记录，音乐任务可以使用 `monthly_music`。数据库约束要求完成记录具有输出路径且没有失败原因，失败/取消/中断记录具有失败原因且没有输出路径；`deleting` 保留输出路径，作为跨文件系统操作的恢复标记。

## 模式迁移与启动校验

`migrateDatabase()` 的迁移清单当前按固定顺序加载 `001-initial.sql` 至 `010-proxy-rules.sql`。新库执行首个迁移后写入 `schema_migrations` 和唯一 `settings.id = 1`，再应用余下迁移；已有库的版本必须从 1 连续递增，且不得超过内置清单。缺少 `schema_migrations` 的非空库、未知/不连续版本和损坏文件都会失败，而不是推测或重建数据。

迁移在 `BEGIN EXCLUSIVE` 内进行，临时关闭外键以便重建表；提交前后执行 `integrity_check` 和 `foreign_key_check`，最终恢复外键开关。更严格的是：运行库的表和索引 `sqlite_schema` 条目必须逐项等于在内存数据库完整应用全部迁移所得的预期模式，且 `settings` **必须恰好有一行 `id = 1`**。因此迁移必须与预期模式和 settings 单例完全一致；手工修改约束、索引或设置行会使下一次启动失败。

演进模式时，应新增 SQL 文件并同步追加 `MIGRATIONS`，并保留可从每个受支持旧版本升级的数据变换。`002`、`006` 和 `008` 通过重建表来演进约束；`008` 将 `deleting` 纳入下载状态并建立部分索引以定位遗留删除；`009` 重建下载表以增加月度音乐布局和文件身份，并保留已删除任务后的自增 ID 高水位；`010` 增加代理规则表。没有降级迁移：若要回滚已运行的新程序，应一并恢复升级前的数据库/数据卷备份。

### 月度音乐与代理规则

`monthly_music` 仅允许 `music:kugou` 或 `music:netease`，要求六字符目标子目录，完成或删除中必须有 `music_file_id`；实际归档时 worker 进一步验证 `YYYYMM` 和唯一产物。`MUSIC_MOUNT_PATH` 必须配置且与普通下载根互不相同、互不嵌套。歌曲以 `<YYYYMM>/<艺术家 - 歌名>.flac` 放在共享月份目录，文件名经规范化和非法字符替换；硬链接创建目标，已有同名文件会失败而不覆盖。完成前记录文件的 inode、出生时间、修改时间和大小组成的身份，读取或删除时验证路径和身份，防止操作被替换的文件。重试保留月份布局和原创建时间。

`proxy_rules` 的 `domains` 是非空 JSON 数组，`proxy_id` 可空，非空时外键限制删除被引用的代理。服务保存时验证 DNS 域名、转小写并拒绝重复；匹配按主机名的完整标签后缀选择最长域名，空代理表示直连，无匹配也返回空。规则是路由选择，下载记录中的代理名称和 URL 则是任务创建时的快照。

## 事务边界与状态机

### 频道与通知

首次同步遵循 `pending -> syncing -> succeeded | failed`。启动检查和首次完成写入使用 `BEGIN IMMEDIATE`：成功时在同一事务中确定平台频道 ID、将频道标为 `succeeded`、写入所有历史视频并完成 initial `channel_checks`；历史视频不生成通知。

计划检查先以事务创建未完成的 scheduled 检查并更新频道开始时间。获取平台数据在事务外进行；成功收敛时，单个 `BEGIN IMMEDIATE` 事务跳过既有视频、插入新视频及通知、完成检查，并更新频道结果和下一次检查时间。任一写入失败即回滚，避免“视频已写入但检查未完成”或部分通知。批量标记通知已读同样先确认所有 ID 存在后再在事务内更新，以免部分成功。

### 下载

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> running: worker claims
  pending --> canceled: cancel or task cancellation
  running --> completed: archive and persist
  running --> failed: task or boundary failure
  running --> canceled: cancellation
  pending --> interrupted: restart recovery
  running --> interrupted: restart recovery
  failed --> pending: retry
  canceled --> pending: retry
  interrupted --> pending: retry
  completed --> deleting: delete ownership
  deleting --> completed: safe restoration
  deleting --> [*]: media removed and row deleted
  failed --> [*]: delete row
  canceled --> [*]: delete row
  interrupted --> [*]: delete row
```

图示为下载持久化状态及可恢复删除的关键转换；旧数据库中的 `downloading` 也被取消和重启恢复识别。

创建频道或直连下载时，服务在 `BEGIN IMMEDIATE` 内再次检查同一 `(platform, platform_video_id)` 是否已有 pending、downloading、running、completed 或 deleting 记录，然后插入 `pending`；只有提交后才入进程队列。这一重复检查将同一进程的并发创建收敛到一个记录。worker 以 `WHERE id = ? AND status = 'pending'` 原子转换为 `running`，进度只在 `running` 时更新；验证产物、归档并清理临时目录后，才以同样的状态前提一次写入 `completed`、输出路径、缩略图、大小、完成时间和 100% 进度。执行失败或取消会将仍在运行的记录收敛为 `failed` 或 `canceled`，并清除速度和 ETA。只有 failed、canceled、interrupted 可重试，重试会清空旧产物元数据并重置为 `pending`。

完成下载的删除是跨 SQLite 与文件系统的两阶段协议。调用者先验证持久化媒体路径和归档布局，再用 `BEGIN IMMEDIATE` 竞争 `completed -> deleting`；只有赢得该转换的调用者可处理文件。普通归档移至 `.vidharbor-delete/<id>`、递归删除后硬删除该行；文件操作失败时，只有已验证输出主媒体仍是非空普通文件，才恢复 `completed`，否则保留 `deleting`。第二个并发删除请求得到进行中错误。

月度音乐目录是共享的，删除只验证身份并 unlink 单曲，不隔离或删除月份目录；文件缺失时删除遗留行，其他验证或删除错误会恢复 `completed` 并报错，避免删除替换文件。

## 重启恢复与操作顺序

`startServer()` 的顺序是：打开数据库并迁移，恢复频道检查，清理下载临时目录，将活动下载改为中断，收敛 `deleting` 记录，最后创建 yt-dlp manager、worker 和频道调度器。恢复未成功即不应开始服务。

```mermaid
flowchart TD
  A[打开数据库并迁移] --> B[恢复频道检查]
  B --> C[按布局清理两个根的临时目录]
  C --> D[事务中标记活动下载为 interrupted]
  D --> E[重放 deleting 下载]
  E --> F[启动 worker 和调度器]
```

图示为成功启动的恢复顺序；任一步骤失败会阻止后续启动。

- `recoverInterruptedChannelSyncs()` 在一个 `BEGIN IMMEDIATE` 事务中完成所有 `finished_at IS NULL` 的 initial/scheduled 检查。initial 检查及 `syncing` 频道变为失败；scheduled 检查和其频道最近检查结果也变为失败，并写明重启原因。
- 启动时先枚举 `pending`、`downloading`、`running` 下载；清理则按布局分别枚举所有现存下载记录，在普通和已配置的音乐根下删除对应的 `.vidharbor-tmp/<id>`，包括终态记录的残留目录。路径必须解析在下载根内且不能是符号链接；清理失败会阻止后续状态更新和服务启动。清理成功后，一个 `BEGIN IMMEDIATE` 事务将枚举到的每一行都转为 `interrupted`，写入重启失败原因、完成时间并清空速度/ETA；记录数不一致会整体回滚。
- `recoverDeletingDownloads()` 按 ID 重放删除收敛：普通归档仍在时继续隔离和删除；原归档与隔离区都不存在时仅删除遗留行。普通归档发生非 `ENOENT` 文件系统故障时启动失败，依据主媒体是否完整决定恢复 `completed` 或保留 `deleting`；月度音乐按上述单文件身份规则处理。

这些恢复规则意味着重启不会继续运行中的下载，也不会把不完整文件报告为完成；用户可显式重试已中断的下载。它们也要求运维人员不要在服务运行时通过其他进程修改下载目录：移动协议仅依赖进程内串行化，没有跨进程锁。

## 验证与变更检查

- `npm test -- --run test/integration/database.test.ts`：连接 PRAGMA、空库至 schema 10、历史数据升级、约束、未知迁移版本、模式漂移和损坏库拒绝。
- `npm test -- --run test/integration/restart-recovery.test.ts`：初始/计划频道检查的重启收敛、活动下载的原子中断，以及临时目录的边界和符号链接保护。
- `npm test -- --run test/integration/download-delete-recovery.test.ts`：`deleting` 两阶段删除、部分文件系统失败、恢复和并发删除所有权。
- `npm test -- --run test/integration/music.test.ts test/integration/settings-proxy-services.test.ts`：音乐归档及代理配置相关行为。

修改 SQL、状态约束或恢复代码时，应同时验证上述三组测试，并检查启动顺序仍保持“迁移与恢复先于 worker/调度器”。
