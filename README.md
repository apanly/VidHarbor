# VidHarbor

中文 | [English](README.en.md)

VidHarbor 是可信内网中的单用户视频和音乐下载工具。你可以订阅 YouTube 和 Bilibili 频道，直接提交单视频地址，或在四个音乐平台搜索歌曲。由你选择要归档的内容。

VidHarbor 没有登录和用户隔离功能。默认使用本地存储，也可以把群晖共享目录挂载到容器的 `/downloads`。

项目采用 GNU AGPL v3.0 许可证，正文见 `LICENSE`。

## 当前功能

- 关注 YouTube 与 Bilibili 频道，人工同步历史视频，并按计划检查新视频。
- 通过站内提醒发现更新；历史同步和后续检查都不会自动下载。
- 从频道视频列表批量创建任务，或直接提交受支持的单视频地址，包括经元宝解析的微信视频号分享链接。
- 在“下载管理”搜索歌曲，核对版本后下载歌曲，优先保存无损音频。音乐和视频共用下载队列。
- 查看任务状态、失败原因和归档信息。可以取消、重试、预览、保存或删除任务。
- 查看固定的下载目录，配置检查间隔、下载并发数和命名代理。
- 在“授权管理”中为 YouTube、Bilibili、X、Facebook、抖音和元宝各保存一份 Netscape Cookie 文件，并上传、完整替换或删除配置。
- 通过只读 SQL 浏览当前 SQLite 数据，辅助本地排查和核对。

<!-- APP_GUIDE_EXCLUDE_START -->

## 界面预览

### 总览

![VidHarbor 总览](docs/screenshots/overview.webp)

### 下载管理

![VidHarbor 下载管理](docs/screenshots/downloads.webp)

### 音乐搜索结果

![按歌手、专辑和时长选择录音版本](docs/screenshots/music-search.webp)

### 频道管理

![VidHarbor 频道管理](docs/screenshots/channels.webp)

### 频道详情

![VidHarbor 频道详情](docs/screenshots/channel-detail.webp)

### 提醒列表

![VidHarbor 提醒列表](docs/screenshots/notifications.webp)

### 授权管理

![VidHarbor 授权管理](docs/screenshots/authorizations.webp)

### 配置管理

![VidHarbor 配置管理](docs/screenshots/settings.webp)

<!-- APP_GUIDE_EXCLUDE_END -->

## 项目边界

频道检查只建立视频记录和提醒。搜索音乐时只返回候选歌曲。只有你明确提交下载任务后，VidHarbor 才会下载文件。

> **只能部署在可信内网：** 项目没有登录、用户隔离和权限系统。接口的同源校验不是身份认证，服务端口不能直接暴露到公网。

## 从配置到归档

只下载音乐或单个视频时，可以直接打开“下载管理”。以下步骤适用于频道订阅。

1. 打开“配置”，确认下载根目录，设置全局检查间隔和下载并发数。
2. **添加频道：** 提交受支持的 YouTube 或 Bilibili 频道地址、自定义名称、网络路径，以及可选的频道检查间隔。
3. **首次同步：** 手动选择最近 1、3、6 或 12 个月。历史视频只进入列表，不生成提醒，也不自动下载。
4. **发现更新：** 后台按检查间隔查询最近 1 个月；数据库中没有出现过的视频会进入频道列表并生成提醒。
5. **选择下载：** 用户从频道视频列表选择内容，或在下载页面提交单视频地址。
6. **本地归档：** 主媒体成功后任务即完成，文件归档到以下载 ID 命名的目录。

## 支持范围

| 能力 | 当前支持 | 明确限制 |
| --- | --- | --- |
| 频道订阅 | YouTube 的 `/channel/<id>` 与 `/@handle`；Bilibili 的 `https://space.bilibili.com/<数字UID>` | YouTube 不包含 Shorts、直播和直播回放；Bilibili 只包含 UP 主普通视频投稿，不包含动态、直播、番剧、收藏夹、合集入口和音频 |
| 直接下载 | 已验证 YouTube、Bilibili、X、Facebook 公开单视频或 Reel；抖音公开单视频地址可提交；微信视频号分享链接经元宝解析后下载 | 不展开主页、播放列表或合集；资源必须能解析为恰好一个条目；需要登录的内容需配置同平台 Cookie |
| 搜索音乐 | 综合搜索酷我、咪咕、酷狗和网易云，也可以指定一个平台 | 音源、地区和账号权限会影响下载结果。 |
| 通用 HTTPS 探测 | 直接下载表单中的其他 HTTPS 地址进入 yt-dlp 单资源探测 | 仍须解析为恰好一个条目并满足必要元数据契约。 |
| Bilibili | 普通视频；多 P 可用 `?p=序号` 指定 | 未指定分 P 时选择第一 P |
| X | 具体视频地址 | 一帖多视频必须带 `/video/序号` |
| Facebook | 公开单视频与公开 Reel | 不支持私密、好友可见、年龄限制或要求登录的内容 |
| 抖音 | `https://www.douyin.com/video/<数字ID>` 公开单视频 | yt-dlp 可能要求 fresh cookies；配置抖音 Cookie 后直接下载会自动传给 yt-dlp，不支持用户主页或合集 |
| 微信视频号 | 仅 `https://weixin.qq.com/sph/<ID>` 分享链接的单视频 | 必须先配置元宝 Cookie；不支持高级选项，不保存缩略图；不支持关注视频号、直播、直播回放、图片类内容和其他视频号地址形式；依赖元宝与视频号未公开接口，接口变化或 Cookie 过期会导致解析失败 |
| 授权管理 | 固定管理 YouTube、Bilibili、X、Facebook、抖音和元宝六个平台 | 每个平台最多保存一份 Netscape `cookies.txt`；元宝 Cookie 只用于解析微信视频号；不支持其他平台、多个账号或其他授权格式 |

直接下载的资源必须提供非空 `extractor_key`、标题以及可安全用于归档文件名的 ID，ID 只能包含字母、数字、下划线和连字符。HTTP 地址、缺少必要元数据的资源以及需要但未提供登录信息的资源会明确失败。

授权管理只校验并保存 Netscape `cookies.txt`：去除空行和注释后必须至少有一条数据记录，每条数据记录必须是制表符分隔的固定七列。格式通过只表示文件已保存且结构正确，不代表登录态当前有效。系统不提供 Cookie 原文查看或下载。Cookie 等同账号登录凭据，只应在可信设备上获取和上传，不得通过聊天、工单、截图、日志或公开文件传递原文。

频道新增或编辑时可选择同平台授权；选中后，频道首次同步、手动检查、定时检查、逐条视频详情请求及频道视频下载使用当前 Cookie 文件。直接下载元数据探测及其媒体下载会在 URL 属于 YouTube、Bilibili、X、Facebook 或抖音且对应授权已配置时自动使用当前 Cookie 文件。

微信视频号不走 yt-dlp 元数据探测：系统用元宝 Cookie 调用元宝接口换取播放凭证，再向视频号预览接口取得标题、作者和视频地址，最后把视频地址交给 yt-dlp 下载；元宝 Cookie 不会传给 yt-dlp。任务只保存分享链接，不保存会过期的视频地址，每次执行下载和重试都会重新解析；同一分享短 ID 视为同一视频。

## 频道如何发现视频

### 首次同步

范围由用户选择，只接受最近 1、3、6 或 12 个月。符合条件的视频标记为历史数据，因此不会产生“新视频”提醒。所选范围内没有普通视频时允许同步成功。

### 后续检查

范围固定为检查开始时间之前最近 1 个自然月，没有用户选项，日期边界当天包含在查询范围内。

调度器每分钟判断频道是否到期。频道设置了覆盖间隔时只使用频道值，否则使用全局间隔；暂停的频道不检查。检查时 yt-dlp 按发布日期边界读取普通视频，系统再用平台视频 ID 与数据库比较，只有未保存过的视频才建立记录和提醒。

新视频通常会在下一次计划检查完成后出现，因此发现延迟取决于检查间隔、最多约一分钟的调度等待，以及目标站点和网络带来的实际检查耗时。用户也可以点击“立即检查”。

## 下载、成功条件与文件

单视频直下载支持提取音频、设置最高分辨率、转码、字幕和时间裁剪。微信视频号只支持默认选项。探测与下载都只处理一个资源，不展开播放列表。

- **成功条件：** 主媒体文件成功并通过校验，任务就算成功；新任务同时保存主媒体文件大小。
- 视频任务会尝试保存缩略图，微信视频号除外。缩略图失败不影响主媒体归档。音乐任务不生成缩略图。
- 视频默认归档到 `<下载挂载目录>/<下载ID>/`。指定子目录后，下载 ID 目录位于该子目录下。微信视频号主媒体以分享短 ID 命名。音乐文件的路径见下方“搜索音乐”。
- **删除行为：** 删除新布局的已完成任务会删除整个下载 ID 目录和数据库记录；升级前的旧记录保持原文件路径。

失败、取消或中断的任务可以手动重试。下载不会自动重试或续传。同一平台的同一视频或歌曲已有排队中、执行中、已完成或删除中的任务时，系统会拒绝重复提交。

“下载管理”默认打开“已完成”。“下载中”展示活动任务，“失败”也包含取消和中断的任务。历史记录缺少文件大小时显示“—”。

## 搜索音乐

镜像内置 [music-lib](https://github.com/guohuiyuan/music-lib/tree/19777370f7e476065fb4851590b1f3e787cb3124)（AGPL-3.0）。无需单独部署 go-music-dl。

1. 打开“下载管理” → “搜索音乐”。空白区域会显示“请搜索”。
2. 保留默认的“综合搜索”或指定平台。输入歌名或歌手，点击“搜索”。
3. 在结果区上下滚动。搜索栏保持固定。核对歌手、专辑和时长，区分录音室版与现场版。
4. 点击“下载歌曲”。页面切换到“下载中”。任务结束后，在“已完成”或“失败”里查看结果。
5. 在“音乐”中点击“试听”直接播放，或点击“下载文件”保存原音频文件。视频仍在独立页面预览。

“全部”“视频”“音乐”共用一个下载队列。切换分类后，状态计数、标题搜索和分页都限定在该分类内。从视频链接提取的音频归入“视频”。

综合搜索并行查询四个平台。部分平台查询失败时，仍展示其他平台的结果。歌名、歌手和专辑均相同且非空，时长与首选来源相差不超过 2 秒时，按酷我、咪咕、酷狗、网易云的顺序合并来源。指定平台时只使用该平台。任务完成后显示实际来源和文件格式。

搜索时，每个平台在 4 秒内检查无损地址。任一来源取得地址时，版本显示「有无损地址」。全部来源均未取得地址时，显示「未取得无损地址」。未查完或网络异常且没有取得地址时，显示「无损未确认」。下载时重新获取地址并校验音频。搜索结果不保证下载权限。请仅保存平台允许下载和本地归档的内容。平台接口和地区限制会影响结果。

VidHarbor 决定音质和格式。每档都按箭头顺序尝试同一版本的所有来源。某个来源无法提供完整音频时，继续尝试下一个来源。当前档全部失败后才降级。

1. FLAC（每个来源先请求 Hi-Res 地址，未取得时再请求无损地址）
2. MP3 320 kbps
3. MP3 128 kbps

本地运行需要 FFmpeg 和 ffprobe。ffprobe 检查 MP3 编码和码率。FFmpeg 解码检查完整性和时长。酷我和咪咕还会比对 FLAC 文件头与解码音频的 MD5 校验值。酷我只移除两种已识别的非音频尾标。时长容差为 1 秒，咪咕为 2 秒。归档时直接复制音频流，不转码。VidHarbor 写入歌名、歌手和专辑。音源提供可用的封面或歌词时，VidHarbor 将其嵌入音频文件。文件检查无法证明母带质量。

默认路径为 `/downloads/Music/<下载ID>/<歌曲ID>.<扩展名>`。扩展名为 `.flac` 或 `.mp3`。删除已完成的任务也会删除归档文件。

### 群晖独立音乐库（可选）

将以下配置合并到现有服务，保留原有的 `/data` 和 `/downloads` 挂载。先确认共享目录的实际卷号和容器用户的读写权限。升级前停机备份数据库和媒体目录。本版本会把数据库升级到版本 11。

```yaml
services:
  app:
    environment:
      MUSIC_MOUNT_PATH: /music
      TZ: Asia/Shanghai
    volumes:
      - type: bind
        source: /volume1/music
        target: /music
        bind:
          create_host_path: false
```

启用后，新歌曲按任务创建时的本地月份归档，例如 `/music/202611/歌手 - 歌名.flac`。重试保留最初的月份。没有歌手时只用歌名。文件名中的路径分隔符会替换成下划线。已有同名文件时任务失败，不覆盖或自动改名。视频和旧音乐任务仍使用原目录。

音乐库须与视频目录分开，不能互相嵌套。音乐临时文件保存在 `/music/.vidharbor-tmp`。音乐库需支持硬链接。请将该隐藏目录排除在媒体扫描和人工整理范围外。不要把独立卷直接挂载到 `/downloads/Music`。

月份目录由多首歌共享。VidHarbor 禁止移动这类任务。删除任务时只删除对应文件。外部替换、编辑或恢复备份后，文件标识变更会阻止通过任务读取或删除文件。挂载整个音乐库会授予容器写入既有曲库的权限。请按需设置群晖 ACL 并单独备份音乐库。

### 音乐账号（可选）

各平台均匿名搜索。酷我和咪咕只支持匿名下载。酷狗和网易云在检查无损地址、下载和重试时可读取各自的授权文件。音乐账号独立于网页“授权管理”中的视频平台。文件只包含一行 Cookie 请求头的值，省略 `Cookie:` 前缀。

- 酷狗音乐使用 `VIDHARBOR_KUGOU_COOKIE_FILE`。
- 网易云音乐使用 `VIDHARBOR_NETEASE_COOKIE_FILE`。

所有能访问此服务的人都可以用这些授权发起下载。请将文件放在仓库、`/data` 和 `/downloads` 之外。不得把 Cookie 提交到仓库。

以酷狗为例，在 `compose.yaml` 旁的 `compose.override.yaml` 中加入以下配置。将 `source` 改为宿主机上已有文件的绝对路径。容器内的 `node` 用户必须能读取该文件。

```yaml
services:
  app:
    environment:
      VIDHARBOR_KUGOU_COOKIE_FILE: /run/secrets/kugou.cookie
    volumes:
      - type: bind
        source: /srv/vidharbor-secrets/kugou.cookie
        target: /run/secrets/kugou.cookie
        read_only: true
        bind:
          create_host_path: false
```

执行 `docker compose config --quiet` 检查配置。等待活动任务结束后执行 `docker compose up -d`。网易云音乐使用独立文件和对应的环境变量。

## 开放 API 与第三方集成

VidHarbor 提供 HTTP API。脚本、应用和自动化服务都可以直接调用，无需安装 MCP 网关。下面介绍视频和音乐下载的常用接口。

**仅限可信内网。** VidHarbor 没有内置身份认证。本文的 POST 请求都需要 `Content-Type: application/json`，以及与服务端收到的协议、主机和端口一致的 `Origin`。同源校验不能替代访问控制。

### 检查连接

默认 Compose 地址为 `http://127.0.0.1:3002`。按实际部署修改 `base`，末尾不加斜杠。以下命令只读取第一页已完成的任务。

```sh
base=http://127.0.0.1:3002
curl -sS "$base/api/downloads?page=1&tab=completed"
```

### 解析和下载视频

将示例 `url` 替换成受支持的单视频 HTTPS 链接。预览和提交使用相同的请求结构，请保留值为 `null` 的字段。`proxyId` 为 `"auto"` 时按域名选择网络路径，为 `null` 时直连，正整数指定代理。

```sh
video='{
  "url": "https://media.example/videos/generic-123456789",
  "proxyId": "auto",
  "targetSubdirectory": null,
  "advancedOptions": {
    "mediaType": "video", "format": null, "quality": null, "codec": null,
    "writeSubtitles": false, "splitChapters": false,
    "timeRangeStart": null, "timeRangeEnd": null
  }
}'
curl -sS -H "Origin: $base" -H "Content-Type: application/json" \
  --data "$video" "$base/api/downloads/direct/preview"
```

预览只返回元数据。核对 `preview.title`、`preview.platform` 和 `preview.durationSeconds`（秒，未知时为 `null`）。用户确认后再执行以下命令，创建下载任务。

```sh
curl -sS -H "Origin: $base" -H "Content-Type: application/json" \
  --data "$video" "$base/api/downloads/direct"
```

### 搜索和下载音乐

1. 向 `POST /api/downloads/music/search` 发送 `{"source":"all","query":"歌名 歌手"}`。来源必填，可选 `all`、`kuwo`、`migu`、`kugou`、`netease`。关键词不能为空，最多 120 个字符。
2. 从响应的 `items` 中选择版本。每项包含 `source`、`id`、`name`、`artist`、`album`、`duration`（秒）、`lossless` 和 `selection`。`lossless` 的取值为 `available`（取得地址）、`unavailable`（未取得地址）或 `unknown`（未确认）。有备选来源时，`alternateSources` 按尝试顺序列出其他平台。
3. 向 `POST /api/downloads/music` 只发送 `{"selection":"所选结果的签名值"}`。原样传入该项的 `selection`。服务重启后，未提交的选择失效，请重新搜索。
4. 任务完成后，按 `outputPath` 读取实际文件名。使用独立曲库时，按 `musicArchive` 核对相对路径。升级前，请先更新只接受 FLAC 路径的客户端。

### 查询任务和获取文件

视频和音乐提交成功时返回 HTTP 202。此时任务刚入队。将下表的 `:id` 换成响应中的 `download.id`，例如 `GET /api/downloads/25`。

| 请求 | 用法 |
| --- | --- |
| `GET /api/downloads` | 返回 `items`、`pagination` 和 `statusCounts`。可用 `page` 翻页、`q` 搜索任务标题、`tab` 筛选 `active`、`completed` 或 `failed`。可选 `kind=music` 或 `kind=video`，省略时返回全部来源。 |
| `GET /api/downloads/:id` | 读取 `download.status`、`download.progressPercent` 和 `download.failureReason`。状态为 `completed` 才表示下载完成。 |
| `POST /api/downloads/:id/cancel` | 发送 `{}` 取消任务。成功返回 HTTP 204。 |
| `POST /api/downloads/:id/retry` | 发送 `{}` 重试失败、取消或中断的任务。成功返回 HTTP 202。 |
| `GET /api/downloads/:id/media` | 在线播放已完成的媒体。 |
| `GET /api/downloads/:id/file` | 以附件方式下载原文件。 |

`outputPath` 是服务器文件路径。客户端应使用 `/media` 或 `/file` 获取文件。两个接口都支持单段 `Range` 请求，例如 `Range: bytes=0-1023`。有效范围返回 HTTP 206，无法满足时返回 HTTP 416。

请求失败时读取 `error.code` 和 `error.message`。例如，重复提交会返回 HTTP 409 和 `DOWNLOAD_ALREADY_EXISTS`。文件不可用时返回 HTTP 404 和 `DOWNLOAD_FILE_UNAVAILABLE`。

### 第三方接入示例 · MCP

支持 MCP 的客户端可以通过独立网关调用上述 API。例如，`family-mcp` 通过 Streamable HTTP 提供 `/vidharbor/mcp` 端点。客户端用网关管理员提供的凭据连接，通过 `tools/list` 查看工具。网关将 `preview_video` 映射到视频预览接口，将 `download_video` 映射到视频提交接口。操作确认和用户授权由接入方负责。VidHarbor 镜像不包含 MCP 网关。

## 界面语言

界面固定支持中文（`zh-CN`）和 English（`en`），默认使用中文。每个页面都提供“中文 / English”入口；切换后刷新当前页面并保留当前路径、查询参数和锚点。

选择结果写入 `vidharbor_language` 会话 Cookie，只在页面刷新和同一浏览器会话内的站内跨页导航中保持。Cookie 缺失、被清除或值不是精确的 `zh-CN`/`en` 时，界面恢复中文；系统不会根据浏览器语言自动选择。

日期和可读数字按当前界面语言显示，但时间语义、业务值和输入输出保持不变。语言切换只影响界面文案，不改变页面路由、API、状态值、数据库结构或任何下载、频道、提醒、授权、配置与数据库浏览流程。

## 页面说明

| 页面 | 用途 |
| --- | --- |
| 总览 | 查看全部最近检查发现更新的频道、提醒与下载汇总、全部活动 yt-dlp 任务及最近 30 条已结束任务 |
| 下载 | 搜索音乐或新建单视频下载。按状态查看任务，取消、重试、预览、保存或永久删除文件。 |
| 频道 | 新增和配置 YouTube 或 Bilibili 频道，触发首次同步、立即检查、暂停、恢复或删除频道 |
| 频道详情 | 筛选和选择视频下载，查看最新下载状态、文件大小、完成时间、失败原因与文件操作，并查看首次同步和后续检查记录 |
| 提醒 | 查看后续检查发现的新视频，打开原始视频或对应频道，并标记单条或全部提醒为已读 |
| 授权管理 | 为 YouTube、Bilibili、X、Facebook、抖音和元宝上传、完整替换或删除 Netscape Cookie 文件，查看配置状态和更新时间 |
| 配置 | 查看固定的下载根目录，设置全局检查间隔、下载并发数，以及管理 HTTP、HTTPS 或 SOCKS5 代理 |
| 数据库 | 查看数据表并执行只读 SQL；用于本地排查，不支持写入 |
| 系统说明 | 展示本 README 中除界面预览外的说明内容；侧边栏最底部的“系统说明”入口指向 `/guide` |
| 下载预览 | 预览已完成下载的媒体；页面语言和错误提示随当前界面语言切换，媒体地址和业务状态保持不变 |

下载、频道、频道视频、频道检查记录和提醒列表均由服务端分页，每页固定 20 条。搜索和状态筛选先在服务端应用，再对结果分页。“全部标记已读”作用于全部提醒，不受当前页限制。

总览中的 yt-dlp 任务快照只保存在当前服务进程内存中。服务或容器重启后，任务历史会清空、任务 ID 会重新从 1 开始；SQLite 中的下载、频道和提醒等业务记录不会因此删除。

## 快速部署与本地开发

项目要求 Docker 与 Docker Compose，支持 `linux/amd64` 和 `linux/arm64`。Intel/AMD Linux、x86_64 服务器和 Intel Mac 使用 AMD64 镜像，ARM64 Linux、ARM 服务器和 Apple Silicon 使用 ARM64 镜像；其他架构不受支持。

### 快速部署（推荐）

正式部署直接使用 GitHub Container Registry 上已经发布的多架构镜像，不需要下载源码或在部署机器上编译：

```sh
mkdir vidharbor && cd vidharbor
curl --fail --location \
  https://raw.githubusercontent.com/apanly/VidHarbor/main/compose.image.yaml \
  --output compose.yaml
docker compose up -d
docker compose ps
```

### 本地开发

开发镜像使用固定版本的 Node.js、Go、music-lib、yt-dlp、FFmpeg 和系统包。若发布镜像没有“搜索音乐”入口，请在包含该功能的源码目录执行 `docker compose up --build -d`。

```sh
git clone https://github.com/apanly/VidHarbor.git
cd VidHarbor
docker compose up --build -d
docker compose ps
```

Compose 默认只监听 `127.0.0.1:3002`，访问地址为 `http://localhost:3002`。容器健康检查请求总览页 `GET /`；健康只表示进程能够提供页面，不代表 YouTube、Bilibili 或代理可达。

如需从可信局域网中的其他设备访问，可将 `compose.yaml` 的端口映射明确改为 `"3002:3000"`，并同时使用宿主机防火墙限制来源。不要把该端口映射到公网。

只下载音乐时，直接打开 `http://localhost:3002/downloads`。首次订阅频道按以下顺序操作。

1. 启动服务并确认容器健康。
2. 在“配置”中确认只读的下载根目录，并设置全局检查间隔和下载并发数。
3. 如需让频道使用登录态，在“授权管理”中上传对应平台的 Netscape Cookie 文件，再在新增或编辑频道时选择该同平台授权。
4. 如有需要，创建 HTTP、HTTPS 或 SOCKS5 命名代理。
5. 添加 YouTube 或 Bilibili 频道并设置唯一的自定义名称。
6. 手工选择 1、3、6 或 12 个月执行首次同步。
7. 后续从提醒或频道页面选择视频下载，也可以在下载页面提交单视频地址。

### 单视频网络规则

在「配置管理 → 单视频网络规则」新增规则。每行填写一个域名，例如 `x.com` 和 `twitter.com`。选择已有代理或直连。域名不含协议、路径、端口或通配符。相同域名只能出现一次。

单视频下载默认使用「自动选择」。系统按原始链接的主机名匹配域名和子域名，优先使用最具体的规则。未匹配时直连。例如可以让 `example.com` 走代理，再给 `media.example.com` 单独设直连。规则以代理 ID 关联，改名后仍生效。删除代理前先移除关联规则或改选其他路径。

预览和提交接口的 `proxyId` 使用 `"auto"` 启用规则，`null` 强制直连，正整数指定代理。预览显示当时的网络路径。提交时重新解析并按当前规则选择，入队后下载和重试保留提交时的路径。频道和音乐搜索不使用这些规则。

选择直连时不会自动切换到代理，指定代理失败时也不会回退到直连。Cookie 会用于明确选择同平台授权的频道同步、检查和频道视频下载，也会在直接下载 URL 属于已配置平台时自动用于元数据探测及其媒体下载。

## 数据与运维

两个持久化挂载缺一不可：

- `/data`：保存 SQLite 数据库和 `cookies/` 目录。默认数据库文件为 `/data/vidharbor.db`，其中包含频道、视频、提醒、下载状态、配置以及可能存在的明文代理凭据；`/data/cookies/` 保存 Cookie 登录凭据。
- `/downloads`：保存下载归档，也是应用固定使用的下载根目录；要更换宿主机存储位置，请修改 Compose 的 volume 挂载。

项目只支持单容器、单实例运行。进程内调度器和 FIFO 下载队列没有多副本协调能力。备份 SQLite 前应停止容器，数据库和下载目录都必须放在持久化挂载中。

“数据库”页面会展示查询结果，包括代理表中可能存在的明文凭据。它只拒绝写 SQL，不提供字段脱敏、查询结果权限控制或资源隔离，因此同样只能在可信内网使用。

Cookie 原文等同账号登录凭据。授权管理页面和 API 只展示是否配置及更新时间，不提供内容回读；仍须限制 `/data` 的宿主机访问权限，并按账号凭据的安全级别保护其备份。

若使用 bind mount，需预先创建宿主机目录，并确认容器用户具有读取、写入和进入权限。持续监控 `/downloads` 的容量、权限和挂载状态。

### 备份

备份必须同时包含 `/data` 和 `/downloads`。以下命令先停止应用，再从当前容器挂载创建两个归档：

```sh
mkdir -p backups
docker compose stop app
docker run --rm \
  --volumes-from "$(docker compose ps -aq app)" \
  -v "$PWD/backups:/backup" \
  alpine:3.22 \
  sh -c 'tar czf /backup/vidharbor-data.tgz -C /data . && tar czf /backup/vidharbor-downloads.tgz -C /downloads .'
docker compose start app
```

`vidharbor-data.tgz` 包含 Cookie 登录凭据及可能存在的代理明文凭据，`vidharbor-downloads.tgz` 包含已下载媒体；两个归档都必须按敏感数据保存，其中 `/data` 备份应按账号凭据的安全级别保护。恢复时应停止应用，并把两个归档分别解压到空的 `/data` 与 `/downloads` 挂载；不要在应用运行时替换 SQLite 文件。

### 升级

升级前先完成备份。快速部署环境执行：

```sh
docker compose pull
docker compose up -d
docker compose ps
```

本地开发环境执行：

```sh
git pull --ff-only
docker compose up --build -d
docker compose ps
```

启动时会自动执行数据库迁移。项目不保证旧版本能够读取新版本已经迁移的数据库，因此回滚代码时必须同时恢复升级前的 `/data` 备份。

## 失败如何处理

- 音乐搜索返回空列表时，可以更换关键词或平台。收到 `MUSIC_SEARCH_FAILED` 时，搜索请求失败，请稍后重试。
- 音乐下载失败时，检查平台是否提供完整音频、账号权限和挂载文件的可读性。
- 频道检查失败会记录原因，不影响其他频道。
- 指定代理失败时不会自动切换为直连；选择直连时也不会自动寻找代理。
- 下载失败不会污染其他任务，也不会覆盖已存在的归档目录或文件。
- 服务重启时，未完成下载标记为“已中断”，未完成首次同步和频道检查标记为“失败”，都不会自动重试。
- 文件缺失或删除失败时保留数据库记录并明确报错，避免出现记录已删但文件状态不明。
- 空间不足、无写入权限、归档目标冲突或媒体校验失败时，请检查任务详情。使用 NAS 前先确认挂载仍然有效，本地目录可写无法证明文件会写入 NAS。

当前不提供：自动下载、自动重试、外部推送、提醒删除、频道地址修改、Cookie 远端有效性验证、代理池和公网安全访问。

## 本地验证

默认测试完全离线，使用临时 SQLite、临时下载目录以及假 yt-dlp/FFmpeg，不访问公网，也不使用真实代理凭据。

宿主机编译需要 Node.js 24 和 Go 1.25 或更高版本。Docker 构建自带 Go 工具链。

```sh
(cd music && go test ./...)
npm ci
npm test -- --run --maxWorkers=1
npm run build
```

真实站点冒烟不属于默认测试。升级固定的 yt-dlp、FFmpeg、Node.js 基础镜像或原生依赖前，必须在目标 CPU 架构和实际部署网络中验证 YouTube 与 Bilibili 频道元数据、YouTube、Bilibili、X、Facebook 和抖音单项资源、配置元宝 Cookie 后的微信视频号分享链接、需要 FFmpeg 合并的下载、原子归档，以及代理和直连路径。

## 项目文档

- [本地打包与发布 Docker 镜像](https://github.com/apanly/VidHarbor/blob/main/docs/release.md)。在本地运行检查。推送代码不会更新 GHCR 的 `latest`。
- 文档索引：`docs/README.md`
- 贡献指南：`CONTRIBUTING.md`
- 安全策略：`SECURITY.md`
- 版本记录：`CHANGELOG.md`

## 参考

微信视频号解析参考了以下开源项目，后续接入其他平台或调整解析方式时可回看：

- [samni728/WechatVideoDL](https://github.com/samni728/WechatVideoDL)：自托管的视频号分享链接解析服务，经无头浏览器调用元宝换取 `finder-preview` 地址并截获真实视频地址，最早提出借元宝解析的思路。
- [firefiy99/yingjie（萤截）](https://github.com/firefiy99/yingjie)：安卓视频提取工具，借元宝网页版接口换取 `exportId` 与 `generalToken`，再调用 `finder-preview` 接口取得视频直链。
- [ltaoo/wx_channels_download](https://github.com/ltaoo/wx_channels_download)：视频号下载器，`pkg/scraper/wxchannels/yuanbao.go` 以纯 HTTP 两步请求实现元宝解析与 `get_feed_info`，本项目据此确认无需浏览器。

## 许可证

Copyright (C) 2026 VidHarbor contributors.

VidHarbor 使用 GNU Affero General Public License v3.0，SPDX 标识为 `AGPL-3.0-only`。如果修改本项目并通过网络向用户提供服务，必须按许可证要求向这些用户提供对应版本的完整源代码。具体权利和义务以 `LICENSE` 正文为准。

通过网络提供 VidHarbor 服务的部署者负责向其用户提供实际运行版本的对应源代码；仅提供上游未修改版本的链接，不能替代对部署者修改内容的源码提供义务。
