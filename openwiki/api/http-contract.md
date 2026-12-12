---
type: HTTP 应用与 API 契约
title: HTTP 应用与 API 契约
description: 说明 Web 页面和 `/api` 的路由装配、请求防护与统一错误语义，并覆盖分页、任务快照、下载 SSE 及安全文件传输。
tags: [api, http, express, security]
sources:
  - id: openwiki-source-03f3a0ca56d51da4cb46f7fa
    resource: repo://src/app.ts
  - id: openwiki-source-198604e930e645fde95804c1
    resource: repo://src/errors.ts
  - id: openwiki-source-956c634089a5c43d9837264d
    resource: repo://src/http/file-stream.ts
  - id: openwiki-source-c527bedd972c347abe18d7f7
    resource: repo://src/http/pagination.ts
  - id: openwiki-source-e9a7718a47393eae527e362a
    resource: repo://src/http/same-origin.ts
  - id: openwiki-source-7449e12ebddc40090d1c1689
    resource: repo://src/music.ts
  - id: openwiki-source-32b2208fe556da72eddf6ac3
    resource: repo://src/routes/authorizations.ts
  - id: openwiki-source-d9ad80634aab76b9d943a5d1
    resource: repo://src/routes/downloads.ts
  - id: openwiki-source-3ddf8184f6dff054c0a5aa9b
    resource: repo://src/routes/proxies.ts
  - id: openwiki-source-09944cc7a9118eeb3bfad47f
    resource: repo://src/routes/yt-dlp-tasks.ts
  - id: openwiki-source-71e51fdd587e66e3fc3f092c
    resource: repo://src/services/download.ts
  - id: openwiki-source-e3aedda8c3b8516f982b8dfb
    resource: repo://src/services/proxy-rules.ts
  - id: openwiki-source-3b39333881bf98480227668e
    resource: repo://src/yt-dlp-task-manager.ts
  - id: openwiki-source-64c8192171b66a28226ed5ab
    resource: repo://test/integration/http-contract.test.ts
generated: { by: "openwiki/0.7.2", at: "2026-12-12T18:21:15.904Z" }
verified:
  - by: openwiki/0.7.2
    at: 2026-12-12T18:21:15.904Z
---

# HTTP 应用与 API 契约

应用将 HTML 页面与 JSON API 明确分开：`createApp()` 把 API 装载在 `/api`，随后才装载 EJS 页面路由；`createApiRouter()` 是将数据库、下载挂载目录、运行时协调器、下载队列、Cookie 授权服务和 `YtDlpTaskManager` 注入各资源路由的组合根。路由层负责 HTTP 边界、形状校验和响应码，频道、下载等持久化与状态规则由服务层拥有（分别见[频道工作流](../channels/workflow.md)和[下载工作流](../downloads/workflow.md)）。

```mermaid
sequenceDiagram
    participant Client
    participant App as Express app
    participant Guard as Origin and body guards
    participant Router as API router
    participant Service
    participant Errors as API error handler
    Client->>App: request to /api
    App->>Guard: set JSON then evaluate guards
    alt unsafe write with wrong origin
        Guard-->>Errors: VALIDATION_ERROR
    else wrong media type or invalid JSON
        Guard-->>Errors: VALIDATION_ERROR
    else valid request
        Guard->>Router: parsed JSON or cookie stream
        Router->>Service: validated operation
        Service-->>Router: result or BusinessError
        Router-->>Client: success response
    end
    Errors-->>Client: JSON error envelope
```

该图展示 `/api` 请求先经过同源与媒体类型边界检查，再由资源路由调用服务；同源检查不是认证机制。

## 装配边界与页面表面

`src/routes/pages.ts` 提供非 API 的 GET 页面：`/`、`/settings`、`/authorizations`、`/channels`、`/channels/:id`、`/notifications`、`/downloads`、`/downloads/preview`、`/database` 与 `/guide`；`/public` 由静态中间件提供。页面根据 `vidharbor_language` Cookie 选择语言、注入翻译数据；API 不根据该 Cookie 改变协议或增加 `Content-Language`。前端交互表面与本地化约定见[Web 界面与国际化](../web/interface-and-i18n.md)。

API router 的资源归属如下。表格刻意描述表面与所有权，而非复制每个成功响应字段。

| 前缀 | 表面 | 路由与服务责任 |
| --- | --- | --- |
| `/api/settings`、`/api/proxies` | 设置读写、下载根配置、代理及路由规则 CRUD | `settings` 和 `proxy` 服务处理配置、持久化与引用约束。 |
| `/api/authorizations/cookies` | 已配置 Cookie 授权列表、创建/替换、删除 | `CookieAuthorizationService` 消费二进制请求流；删除前路由检查是否仍被频道引用。 |
| `/api/channels` | 频道 CRUD、首次同步、检查、暂停/恢复、更新、视频与检查记录分页 | 路由在选中 YouTube/Bilibili Cookie 授权时确认其已配置，并将异步同步/检查交给频道服务和任务管理器。 |
| `/api/notifications` | 通知分页及单条、批量、全部标为已读 | 通知服务拥有读取状态。 |
| `/api/downloads` | 直连预览/创建、频道批量创建、列表/详情、取消、重试、移动、删除、目录、媒体 | 下载服务拥有队列、文件路径与生命周期；创建及重试异步接受时使用 `202`。 |
| `/api/yt-dlp/tasks` | 进程内 yt-dlp 任务快照 | 仅返回任务管理器当前快照，不能用来创建或取消任务。 |
| `/api/database` | 表清单和 SQL 查询 | `/query` 只接受非空 `sql`，并拒绝非只读 prepared statement。 |

## 请求约束：同源保护不等于认证

所有 `/api` 响应在进入路由前默认设为 `application/json`。对 `POST`、`PUT`、`PATCH`、`DELETE`，`requireSameOrigin` 要求 `Host` 和 `Origin` 都存在，且 `Origin` 精确等于 `${request.protocol}://${host}`；缺失或不匹配返回 `400 VALIDATION_ERROR`。GET/HEAD 不经过该写操作检查。

这是对浏览器跨站写入的 same-origin/CSRF 边界，**不是用户身份认证或授权**：代码没有会话身份、Bearer token 或角色检查。部署时仍须将服务置于可信网络与正确的反向代理协议/Host 配置之后；相关暴露面与配置见[安全与配置](../operations/security-and-configuration.md)。

写请求的内容类型在 JSON 解析之前检查：通常 `POST`、`PUT`、`PATCH` 必须是 `application/json`。唯一的路径例外是 `POST` 或 `PUT /api/authorizations/cookies/:platform`，它必须为 `application/octet-stream`，请求对象作为未缓冲流传给 Cookie 服务；相似路径、其他方法或其他写端点仍要求 JSON。JSON 语法错误也规范化为 `400 VALIDATION_ERROR`。资源路由继续进行严格的领域形状校验，例如动作端点要求空对象，下载移动请求仅允许 `targetSubdirectory`，ID 与 `page` 必须为正的安全整数。

## 响应、业务错误与分页

成功响应由各端点定义，常以资源名包裹，如 `{ "download": ... }`、`{ "items": ..., "pagination": ... }`；无正文的取消、移动和删除使用 `204`。错误则是整个 API 的稳定约定：

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "..." } }
```

`BusinessError` 的 code 经 `ERROR_HTTP_STATUS` 映射：参数、Origin、媒体类型为 400；资源或不可用文件为 404；名称冲突、仍被引用、重复下载及删除竞争为 409；领域验证、平台/元数据和下载根问题为 422；Range 不满足为 416；持久化失败为 500。未知异常不会将原消息或堆栈发给客户端，而是记录不含敏感值的 `api_internal_error`（方法、路径、错误类名），并返回固定的 `500 PERSISTENCE_ERROR`。因此客户端应以 `error.code` 分支，而不是解析自然语言 `message`。

分页复用 `PAGE_SIZE = 20`：`page` 缺省为 1，必须为十进制正整数且其 offset 为安全整数；响应分页元数据含 `page`、`pageSize`、`totalItems`、`totalPages`。频道列表、频道视频、频道检查、通知和下载列表采用此结构；频道视频与下载列表还接受未修剪的字符串 `q` 进行标题匹配。下载的 `tab` 可为 `active`、`completed`、`failed` 或缺省的全部：active 包含 pending/downloading/running/deleting，failed 包含 failed/canceled/interrupted。

## 下载快照、SSE 与文件响应

`GET /api/yt-dlp/tasks` 返回 `YtDlpTaskManager.getSnapshot()` 的按 ID 升序进程内视图。每项有类型、`queued`/`running`/`succeeded`/`failed`/`canceled` 状态、时间戳及失败原因；它不是数据库历史，也会在进程重启后消失。下载列表是数据库快照，而 `GET /api/downloads/events` 将相同的 page/tab/q 筛选结果以 SSE `event: downloads` 推送：连接立即发送一次，之后每 10 秒重查，仅在序列化 JSON 改变时发送。连接关闭会清除计时器、取消 `RuntimeCoordinator` 注册并结束响应；重查错误亦关闭流并报告运行时错误。消费者应把每个事件视为完整替换快照，而非增量补丁。

`GET /api/downloads/:id/media`、`/file`、`/thumbnail` 由下载服务在每次读取前重新验证文件安全性。它们接受单一 `Range: bytes=start-end`、开放末端范围和后缀范围，并也按 GET handler 支持 HEAD：有效 Range 返回 `206` 与 `Content-Range`，无效范围返回 `416` 及 `Content-Range: bytes */size`；响应给出 `Accept-Ranges` 和正确的长度。`file` 使用 attachment，media 与 thumbnail 内联。文件流错误在响应已开始后销毁连接，否则转换为 `DOWNLOAD_FILE_UNAVAILABLE`；客户端过早断开时关闭可读流，避免句柄泄露。

列表按 `created_at DESC, id DESC` 排序，返回 `{ items, pagination, statusCounts }`；`statusCounts` 是全库各状态计数，不受 `tab` 或 `q` 筛选影响。月度音乐归档且已有输出路径的快照另含 `musicArchive`。详情为 `GET /api/downloads/:id`，目录列表为 `GET /api/downloads/folders`。频道批量创建 `POST /api/downloads/channel` 必须恰含 `videoIds` 数组、`proxyId`（`"channel"`、null 或正整数）和 `targetSubdirectory`（字符串或 null），返回 `202 { downloads }`。直连预览 `POST /api/downloads/direct/preview` 返回 `{ preview }`，创建 `POST /api/downloads/direct` 返回 `202 { download }`。取消和重试分别为 `POST /api/downloads/:id/cancel` 与 `/retry`，均要求 `{}`，分别返回 204 和 202；移动 `POST /api/downloads/:id/move` 只接受 `{ targetSubdirectory }` 并返回 204，删除 `DELETE /api/downloads/:id` 返回 204。领域状态与路径约束仍由服务层判断。

下载 API 的具体创建输入、路径限制、移动冲突与状态迁移属于[下载工作流](../downloads/workflow.md)；微信视频号的授权前提见[微信视频号直连下载](../downloads/weixin.md)。

## 音乐搜索与选择

`POST /api/downloads/music/search` 的 JSON 必须恰含 `source` 和 `query`：来源为 `kugou` 或 `netease`，查询去除首尾空白后不得为空，原始长度最多 120，不能含 NUL。服务以修剪后的查询调用 `dist/vidharbor-music` 搜索，超时 20 秒；进程失败、JSON 无效或结果不符合曲目结构时返回 `422 MUSIC_SEARCH_FAILED`。成功返回 `{ items }`，每项包括 source、id、name、artist、album、duration 和 `selection`。

`POST /api/downloads/music` 只接受 `{ selection }`，验证服务端搜索结果的 HMAC 签名后按该确切曲目创建任务，返回 `202 { download }`。不能通过修改曲目字段或 token 来选择其他歌曲；签名密钥在进程启动时随机生成，重启后旧 selection 失效，客户端须重新搜索。音乐任务使用直连；未配置音乐挂载时放在下载根的 `Music`，配置后使用月度归档。下载与归档的生命周期见[下载工作流](../downloads/workflow.md)。

## 代理路由规则

`GET /api/proxies/rules` 返回 `{ items }`；`POST` 创建规则返回 201 和规则对象，`PATCH /api/proxies/rules/:id` 用完整对象替换并返回规则对象，`DELETE` 返回 204。输入必须恰含非空 `domains` 数组与 `proxyId`（null 表示直连，或现有代理的正整数 ID）。域名转为小写，只接受 DNS 名称，不接受 URL、通配符或 IP；同一规则内或不同规则间的重复域名返回 `409 PROXY_DOMAIN_EXISTS`，不存在的代理或规则返回相应 404。

直连视频的预览和创建均在 `proxyId: "auto"` 时按 URL 主机名匹配规则：精确主机或以点分隔的子域名匹配，最长域名优先；无匹配或匹配到 null 均直连。显式代理选择不走自动规则。自动预览附带解析出的 `proxyName`，创建时重新探测和匹配，因此规则变动可能影响随后创建的任务；规则并非所有网络请求的全局代理策略。

## 变更与验证重点

扩展端点时，应在 `createApiRouter()` 装配 router，保持 `/api` 中间件顺序，并以 `BusinessError` 表达预期业务失败；不要让服务异常直接成为 HTTP 文本。若增加非 JSON 写上传，必须精确收窄 `requireJsonBody` 的路径例外，以免意外绕过 JSON 守卫。同样，新增文件响应应复用服务侧安全打开与流关闭模式，而非把持久化路径直接交给 Express。

聚焦集成测试包括：`test/integration/http-contract.test.ts` 验证 JSON/二进制媒体类型、Origin 拒绝、解析错误和无秘密的未知错误；`test/integration/download-api.test.ts` 覆盖下载创建、SSE、Range、HEAD 和文件安全场景；`test/integration/yt-dlp-tasks-api.test.ts` 覆盖任务快照；`test/integration/settings-proxy-api.test.ts` 覆盖路由规则，`test/integration/music.test.ts` 覆盖音乐输入与队列归档。这些测试使用真实 Express 服务器，因此可捕捉中间件顺序和连接语义的回归。
