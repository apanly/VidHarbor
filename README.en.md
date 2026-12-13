# VidHarbor

[中文](README.md) | English

VidHarbor downloads videos and music for a single user on a trusted private network. Follow YouTube and Bilibili channels, submit individual video links, or search four music services. You choose what to archive.

VidHarbor has no login or user isolation. It stores files locally by default. You can also mount a Synology share at `/downloads` in the container.

The project is licensed under GNU AGPL v3.0. See `LICENSE` for the full text.

## Current Features

- Follow YouTube and Bilibili channels, manually synchronize historical videos, and check for new videos on a schedule.
- Discover updates through in-app notifications. Neither historical synchronization nor subsequent checks download videos automatically.
- Create download tasks in batches from a channel's video list, or submit a supported single-video URL directly, including WeChat Channels share links resolved through Yuanbao.
- Search for music in Downloads, select a recording and download it in the best available quality. Music and video share the same queue.
- View task status, failure reasons and archive details. Cancel, retry, preview, save or delete tasks.
- View the fixed download directory and configure check intervals, download concurrency, and named proxies.
- Save one Netscape Cookie file for each of YouTube, Bilibili, X, Facebook, Douyin, and Yuanbao under Authorization Management, with upload, full replacement, and deletion support.
- Browse current SQLite data with read-only SQL for local diagnostics and verification.

<!-- APP_GUIDE_EXCLUDE_START -->

## Interface Preview

### Overview

![VidHarbor overview](docs/screenshots/overview.webp)

### Downloads

![VidHarbor downloads](docs/screenshots/downloads.webp)

### Music search results

![Select a recording by artist, album and duration](docs/screenshots/music-search.webp)

### Channels

![VidHarbor channels](docs/screenshots/channels.webp)

### Channel Details

![VidHarbor channel details](docs/screenshots/channel-detail.webp)

### Notifications

![VidHarbor notifications](docs/screenshots/notifications.webp)

### Authorization Management

![VidHarbor authorization management](docs/screenshots/authorizations.webp)

### Settings

![VidHarbor settings](docs/screenshots/settings.webp)

<!-- APP_GUIDE_EXCLUDE_END -->

## Project Boundaries

Channel checks create video records and notifications. Music searches return candidate tracks. Downloads start only when you submit a task.

> **Deploy only on a trusted private network:** The project has no login, user isolation, or authorization system. Same-origin checks are not authentication, and the service port must never be exposed directly to the public internet.

## From Configuration to Archive

For music or a single video, go straight to Downloads. Follow these steps for channel subscriptions.

1. Open Settings, confirm the download root and set the global check interval and download concurrency.
2. **Add a channel:** Submit a supported YouTube or Bilibili channel URL, custom name, network route, and optional channel-specific check interval.
3. **Run the initial sync:** Manually select the most recent 1, 3, 6, or 12 months. Historical videos only enter the list; they do not create notifications or downloads.
4. **Discover updates:** The background scheduler checks the most recent month at the configured interval. Videos not already in the database enter the channel list and create notifications.
5. **Select downloads:** Choose videos from a channel's video list, or submit a single-video URL on the Downloads page.
6. **Archive locally:** A task completes when the main media succeeds. Files are archived in a directory named with the download ID.

## Support Matrix

| Capability | Currently supported | Explicit limitations |
| --- | --- | --- |
| Channel subscriptions | YouTube `/channel/<id>` and `/@handle`; Bilibili `https://space.bilibili.com/<numeric-UID>` | YouTube excludes Shorts, live streams, and live replays. Bilibili includes only regular creator uploads and excludes posts, live streams, series, favorites, collection entry points, and audio. |
| Direct downloads | Verified for public single videos or Reels from YouTube, Bilibili, X, and Facebook; public single-video Douyin URLs can be submitted; WeChat Channels share links are downloaded after Yuanbao resolution | Home pages, playlists, and collections are not expanded. A resource must resolve to exactly one entry. Login-required content needs a Cookie for the same platform. |
| Music search | Search Kuwo, Migu, Kugou and NetEase Music together or individually. | Availability depends on the recording, region and account permissions. |
| Generic HTTPS probing | Other HTTPS links in the direct download form go through the yt-dlp single-resource probe. | Each link must resolve to one item with all required metadata. |
| Bilibili | Regular videos; use `?p=<number>` to select a part in a multi-part video | The first part is selected when no part is specified. |
| X | A specific video URL | Posts with multiple videos must include `/video/<number>`. |
| Facebook | Public single videos and public Reels | Private, friends-only, age-restricted, and login-required content is unsupported. |
| Douyin | Public single videos at `https://www.douyin.com/video/<numeric-ID>` | yt-dlp may require fresh cookies. Once a Douyin Cookie is configured, direct downloads pass it to yt-dlp automatically. User profiles and collections are unsupported. |
| WeChat Channels | Single videos from `https://weixin.qq.com/sph/<ID>` share links only | A Yuanbao Cookie must be configured first. Advanced options and thumbnails are unsupported. Following Channels accounts, live streams, live replays, image posts, and other Channels URL forms are unsupported. Resolution depends on undocumented Yuanbao and Channels endpoints, so endpoint changes or an expired Cookie cause failures. |
| Authorization management | YouTube, Bilibili, X, Facebook, Douyin, and Yuanbao are fixed supported platforms | At most one Netscape `cookies.txt` file per platform. The Yuanbao Cookie is used only to resolve WeChat Channels videos. Other platforms, multiple accounts, and other authorization formats are unsupported. |

A direct-download resource must provide a non-empty `extractor_key`, a title, and an ID safe for archive filenames. The ID may contain only letters, digits, underscores, and hyphens. HTTP URLs, resources missing required metadata, and resources requiring unavailable login information fail explicitly.

Authorization Management only validates and stores Netscape `cookies.txt` files. After blank and comment lines are removed, the file must contain at least one data record, and every data record must contain exactly seven tab-separated columns. Passing validation only means the file was saved and is structurally valid; it does not prove that the login session is currently valid. The system does not display or download raw Cookie contents. Cookies are equivalent to account login credentials and must only be obtained and uploaded on trusted devices. Never send raw Cookie contents through chat, issues, screenshots, logs, or public files.

When adding or editing a channel, authorization for the same platform can be selected. Once selected, the current Cookie file is used for the initial sync, manual checks, scheduled checks, per-video detail requests, and channel video downloads. Direct-download metadata probing and media downloading automatically use the current Cookie file when the URL belongs to YouTube, Bilibili, X, Facebook, or Douyin and the matching authorization is configured.

WeChat Channels does not use yt-dlp metadata probing. The system uses the Yuanbao Cookie to obtain a playback token from Yuanbao, requests the title, author, and video URL from the Channels preview endpoint, and then hands the video URL to yt-dlp for download. The Yuanbao Cookie is never passed to yt-dlp. Tasks store only the share link, not the expiring video URL, so every download run and retry resolves it again. The same share short ID is treated as the same video.

## How Channels Discover Videos

### Initial Sync

The user selects the range, which must be the most recent 1, 3, 6, or 12 months. Matching videos are marked as historical and therefore do not create new-video notifications. An initial sync may succeed when the selected range contains no regular videos.

### Subsequent Checks

The range is fixed to the most recent calendar month before the check start time. There is no user option, and the boundary date is included.

Every minute, the scheduler determines which channels are due. A channel-specific interval overrides the global interval; paused channels are skipped. yt-dlp reads regular videos within the publication-date boundary, after which the system compares platform video IDs with the database. Only previously unseen videos create records and notifications.

New videos usually appear after the next scheduled check completes. Discovery latency therefore depends on the check interval, up to roughly one minute of scheduler delay, and the actual time required by the target site and network. The user can also click Check Now.

## Downloads, Success Criteria, and Files

Direct video downloads support audio extraction, resolution limits, transcoding, subtitles and time ranges. WeChat Channels supports only the default options. Probing and downloading operate on one resource without expanding playlists.

- **Success criteria:** A task succeeds once the main media file is downloaded and validated. New tasks also store the main media file size.
- Video tasks try to save thumbnails except for WeChat Channels. Thumbnail failure does not block media archiving. Music tasks skip thumbnails.
- Videos default to `<downloads-mount>/<download-ID>/`. If you select a subdirectory, it contains the download ID directory. WeChat Channels files use the share short ID. See Music search below for the music path.
- **Deletion:** Deleting a completed task using the new layout removes the entire download-ID directory and its database record. Records created before the layout upgrade retain their original file paths.

You can manually retry failed, canceled or interrupted tasks. Downloads never retry or resume automatically. VidHarbor rejects duplicate video or track IDs on the same platform while a matching task is queued, running, completed or being deleted.

Downloads opens the Completed tab by default. Active shows ongoing tasks. Failed includes canceled and interrupted tasks. Older records without a reliable file size display `—`.

## Music search

The image includes [music-lib](https://github.com/guohuiyuan/music-lib/tree/19777370f7e476065fb4851590b1f3e787cb3124) (AGPL-3.0). No separate go-music-dl service is required.

1. Open Downloads → Find music. The empty panel prompts you to search for a song or artist.
2. Keep All services or select one service. Enter a song or artist and click Search.
3. Scroll through the results with the search controls in view. Check the artist, album and duration to distinguish studio recordings from live versions.
4. Click Download song. The page switches to Active. Check Completed or Failed when the task finishes.
5. Under Music, click Listen to play the track inline or Download file to save the original audio file. Video previews still open in a separate page.

All, Video and Music share one download queue. Status counts, title search and pagination follow the selected category. Tracks extracted from video URLs remain under Video.

Each service has four seconds to check lossless URLs. A version is available if any source returns a URL. If no source returns one, incomplete checks give an unknown result. VidHarbor requests a fresh URL and verifies the audio at download time.

Only save music you have permission to download and archive. Search results do not guarantee access. Availability varies by network and account.

All services queries the four services in parallel and keeps results even if one service fails. Matching versions require identical nonempty titles, artists and albums, with durations within two seconds of the first choice. Selecting a single service limits downloads to that service. Completed tasks show the actual source and file format.

VidHarbor chooses the quality and format. At each quality level it tries the listed sources for the same recording in order (Kuwo, Migu, Kugou, NetEase). It moves to the next level only if none can supply a complete track.

1. FLAC (request a Hi-Res URL first, then a lossless URL if needed)
2. MP3 at 320 kbps
3. MP3 at 128 kbps

Local installations require FFmpeg and ffprobe. VidHarbor uses ffprobe to verify the MP3 codec and bitrate. FFmpeg decodes the file to check integrity and duration. For Kuwo and Migu FLAC files, the MD5 checksum of the decoded audio must match the FLAC header. Only two known non-audio trailers are removed from Kuwo files. The duration tolerance is one second, or two seconds for Migu. VidHarbor copies the audio stream without transcoding and writes title, artist and album tags. It embeds cover art and lyrics when available from the source. These checks cannot establish the quality of the master recording.

The default path is `/downloads/Music/<download-id>/<track-id>.<extension>` with a `.flac` or `.mp3` extension. Deleting a completed task also deletes its archived files.

### Separate music library on Synology (optional)

Merge these entries into the existing service. Keep both `/data` and `/downloads`. Verify the volume number and grant the container user read and write access. Stop the service and back up the database and media before upgrading to schema version 11.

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

New songs use the local month when the task was created, for example `/music/202611/Artist - Title.flac`. Retries retain that month. A missing artist leaves only the title. Path separators become underscores. If a filename already exists, the task fails without overwriting it. Existing tasks and videos keep their paths.

Use separate, non-overlapping roots. Music staging uses `/music/.vidharbor-tmp` on the same filesystem as the destination. Hard links are required. Exclude the staging folder from library scanning. Do not mount a separate volume at `/downloads/Music`.

Monthly tasks cannot be moved. Deletion targets only the individual file. Replacing, editing or restoring a file can change its identity and prevent access or deletion through the task. Mounting a writable library grants the container access to existing tracks. Set appropriate NAS permissions and back up the library separately.

### Optional music accounts

Searches are anonymous. Kuwo and Migu downloads are anonymous. Kugou and NetEase lossless checks, downloads and retries can use separate credential files. The Authorization Management page handles video services separately. Each file contains the single-line Cookie header value without the `Cookie:` prefix.

- Kugou uses `VIDHARBOR_KUGOU_COOKIE_FILE`.
- NetEase Music uses `VIDHARBOR_NETEASE_COOKIE_FILE`.

Anyone who can reach VidHarbor can initiate downloads with these credentials. Keep the files outside the repository, `/data` and `/downloads`. Never commit them.

For Kugou, add this configuration to `compose.override.yaml` next to `compose.yaml`. Replace `source` with the absolute path of an existing host file. The container’s `node` user must have read access.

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

Validate with `docker compose config --quiet`. Once active tasks finish, run `docker compose up -d`. For NetEase Music, use its own file and the corresponding environment variable.

## HTTP API and third-party integrations

Scripts, applications and automation services can call VidHarbor's HTTP API directly without an MCP gateway. This section covers the main video and music download endpoints.

**Use a trusted private network.** VidHarbor has no built-in authentication. Every POST request below requires `Content-Type: application/json` and an `Origin` matching the scheme, host and port received by the service. Same-origin checks do not authenticate callers.

### Check the connection

The default Compose address is `http://127.0.0.1:3002`. Adjust `base` for your deployment and omit the trailing slash. This read-only example retrieves the first page of completed tasks.

```sh
base=http://127.0.0.1:3002
curl -sS "$base/api/downloads?page=1&tab=completed"
```

### Preview and download a video

Replace the example `url` with a supported single-video HTTPS URL. Preview and submission use the same request structure. Keep fields with `null` values. For `proxyId`, use `"auto"` for domain routing, `null` for a direct connection or a positive integer to select a proxy.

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

The preview returns metadata without creating a download. Check `preview.title`, `preview.platform` and `preview.durationSeconds` (seconds or `null` if unknown). After user confirmation, run the following command to queue the download.

```sh
curl -sS -H "Origin: $base" -H "Content-Type: application/json" \
  --data "$video" "$base/api/downloads/direct"
```

### Search for and download music

1. Send `{"source":"all","query":"song artist"}` to `POST /api/downloads/music/search`. Choose `all`, `kuwo`, `migu`, `kugou` or `netease` and provide a nonblank query of up to 120 characters.
2. Choose a recording from the response's `items`. Each item includes `source`, `id`, `name`, `artist`, `album`, `duration` in seconds, `lossless` and `selection`. The `lossless` field reports `available`, `unavailable` or `unknown`. If present, `alternateSources` lists other matching services in attempt order.
3. Send only `{"selection":"signed value from the chosen result"}` to `POST /api/downloads/music`. Pass the exact `selection` value. Unsubmitted selections expire on restart. Search again to obtain a new one.
4. Read the actual filename from `outputPath` when the task completes. For a separate library, use `musicArchive` to match the relative path. Update clients that require FLAC paths before upgrading VidHarbor.

### Check tasks and retrieve files

HTTP 202 confirms that a video or music download entered the queue. Replace `:id` below with the returned `download.id`, for example `GET /api/downloads/25`.

| Request | Usage |
| --- | --- |
| `GET /api/downloads` | Returns `items`, `pagination` and `statusCounts`. Use `page` for pagination, `q` to search task titles and `tab` to filter by `active`, `completed` or `failed`. Use `kind=music` or `kind=video` to filter by source. Omit `kind` to include both. |
| `GET /api/downloads/:id` | Read `download.status`, `download.progressPercent` and `download.failureReason`. Only `completed` indicates success. |
| `POST /api/downloads/:id/cancel` | Send `{}` to cancel. Success returns HTTP 204. |
| `POST /api/downloads/:id/retry` | Send `{}` to retry a failed, canceled or interrupted task. Success returns HTTP 202. |
| `GET /api/downloads/:id/media` | Play completed media inline. |
| `GET /api/downloads/:id/file` | Download the original file as an attachment. |

`outputPath` refers to a server path. Clients retrieve files through `/media` or `/file`. Both support single byte ranges such as `Range: bytes=0-1023`. A valid range returns HTTP 206. An unsatisfiable range returns HTTP 416.

Read `error.code` and `error.message` on failure. Duplicate submissions return HTTP 409 with `DOWNLOAD_ALREADY_EXISTS`. Unavailable files return HTTP 404 with `DOWNLOAD_FILE_UNAVAILABLE`.

### Integration example · MCP

MCP clients can access the API through a separate gateway. For example, `family-mcp` exposes `/vidharbor/mcp` over Streamable HTTP. Clients authenticate with gateway credentials and use `tools/list` to discover tools. The gateway maps `preview_video` to the preview endpoint and `download_video` to the submission endpoint. The integration handles user access and confirmation. The VidHarbor image does not include an MCP gateway.

## Interface Language

The interface supports exactly Chinese (`zh-CN`) and English (`en`), with Chinese as the default. Every page provides a Chinese / English switcher; switching reloads the current page while preserving its path, query parameters, and fragment.

The selection is stored in the `vidharbor_language` session Cookie and persists only across page refreshes and in-app navigation within the same browser session. The interface returns to Chinese when the Cookie is missing, cleared, or not exactly `zh-CN` or `en`; browser language is never used for automatic selection.

Dates and human-readable numbers follow the current interface language, while time semantics, business values, and inputs and outputs remain unchanged. Language switching affects interface text only; it does not change page routes, APIs, status values, the database schema, or any download, channel, notification, authorization, settings, or database-browsing workflow.

## Pages

| Page | Purpose |
| --- | --- |
| Overview | View every channel with updates from its latest check, notification and download summaries, all active yt-dlp tasks, and the 30 most recent finished tasks. |
| Downloads | Search for music or submit a single video. Filter tasks by status and cancel, retry, preview, save or permanently delete files. |
| Channels | Add and configure YouTube or Bilibili channels, and trigger the initial sync, check now, pause, resume, or delete actions. |
| Channel Details | Filter and select videos for download; view current download state, file size, completion time, failure reason, and file actions; and inspect initial-sync and subsequent-check records. |
| Notifications | View new videos found by subsequent checks, open the original video or channel, and mark one or all notifications as read. |
| Authorization Management | Upload, fully replace, or delete a Netscape Cookie file for YouTube, Bilibili, X, Facebook, Douyin, or Yuanbao, and view configuration state and update time. |
| Settings | View the fixed download root, configure the global check interval and download concurrency, and manage HTTP, HTTPS, or SOCKS5 proxies. |
| Database | View tables and run read-only SQL for local diagnostics. Writes are unsupported. |
| System Guide | Display this README without the interface preview. The System Guide link at the bottom of the sidebar points to `/guide`. |
| Download Preview | Preview media from a completed download. The page language and error messages follow the current interface language, while media URLs and business status values remain unchanged. |

Downloads, channels, channel videos, channel checks, and notifications are paginated by the server at 20 items per page. Search and state filters are applied on the server before pagination. Mark All as Read applies to all notifications, regardless of the current page.

The yt-dlp task snapshot on the Overview page exists only in memory for the current service process. Restarting the service or container clears task history and resets task IDs to 1. Business records such as downloads, channels, and notifications remain in SQLite.

## Quick Deployment and Local Development

The project requires Docker and Docker Compose and supports `linux/amd64` and `linux/arm64`. Intel/AMD Linux, x86_64 servers, and Intel Macs use the AMD64 image. ARM64 Linux, ARM servers, and Apple Silicon use the ARM64 image. Other architectures are unsupported.

### Quick Deployment (Recommended)

For production deployment, use the published multi-architecture image from GitHub Container Registry. You do not need to download the source or build on the deployment machine:

```sh
mkdir vidharbor && cd vidharbor
curl --fail --location \
  https://raw.githubusercontent.com/apanly/VidHarbor/main/compose.image.yaml \
  --output compose.yaml
docker compose up -d
docker compose ps
```

### Local Development

The development image pins Node.js, Go, music-lib, yt-dlp, FFmpeg and system packages. If the published image lacks Find music, run `docker compose up --build -d` from a source checkout that includes music search.

```sh
git clone https://github.com/apanly/VidHarbor.git
cd VidHarbor
docker compose up --build -d
docker compose ps
```

By default, Compose listens only on `127.0.0.1:3002`; open `http://localhost:3002`. The container health check requests the Overview page at `GET /`. A healthy status means only that the process can serve the page, not that YouTube, Bilibili, or a proxy is reachable.

To allow access from other devices on a trusted LAN, explicitly change the port mapping in `compose.yaml` to `"3002:3000"` and restrict sources with the host firewall. Never map the port to the public internet.

For music only, open `http://localhost:3002/downloads`. For your first channel subscription, follow these steps.

1. Start the service and confirm that the container is healthy.
2. Confirm the read-only download root under Settings, then set the global check interval and download concurrency.
3. If a channel requires a logged-in session, upload the platform's Netscape Cookie file under Authorization Management, then select that same-platform authorization when adding or editing the channel.
4. Create an HTTP, HTTPS, or SOCKS5 named proxy if needed.
5. Add a YouTube or Bilibili channel with a unique custom name.
6. Manually select 1, 3, 6, or 12 months for the initial sync.
7. Select videos from a notification or channel page for subsequent downloads, or submit a single-video URL on the Downloads page.

### Single video routing

In Settings, open Single video routing and add a rule. Enter one domain per line, for example `x.com` and `twitter.com`. Choose an existing proxy or Direct. Omit protocols, ports, paths and wildcards. Each domain can appear only once. Rules reference proxy IDs and survive renames. Reassign or remove rules before deleting their proxy.

Automatic mode matches the original URL host and its subdomains. The most specific rule wins. Unmatched links connect directly. For example, route `example.com` through a proxy and set `media.example.com` to Direct.

For preview and submission, set `proxyId` to `"auto"` for automatic routing, `null` for Direct or a positive integer for a specific proxy. Preview shows the current route. Submission probes again with current rules. Queued downloads and retries keep the route selected at submission. Channel and music searches are unchanged.

Direct mode never switches automatically to a proxy, and a failed named proxy never falls back to a direct connection. Cookies are used by channel sync, checks, and channel video downloads that explicitly select same-platform authorization, and are applied automatically to direct-download metadata probing and media downloading when the URL belongs to a configured platform.

## Data and Operations

Both persistent mounts are required:

- `/data`: Stores the SQLite database and `cookies/` directory. The default database file is `/data/vidharbor.db`; it contains channels, videos, notifications, download state, configuration, and potentially plaintext proxy credentials. `/data/cookies/` stores Cookie login credentials.
- `/downloads`: Stores download archives and is the application's fixed download root. Change the Compose volume mount to use a different host storage location.

The project supports one container and one instance only. The in-process scheduler and FIFO download queue provide no coordination between replicas. Stop the container before backing up SQLite, and keep both the database and download directory on persistent mounts.

The Database page displays query results, including potential plaintext credentials in the proxy table. It rejects write SQL but provides no field redaction, query-result authorization, or resource isolation, so it must also be used only on a trusted private network.

Raw Cookie contents are equivalent to account login credentials. The Authorization Management page and API show only whether a file is configured and when it was updated; they do not expose the contents. Access to `/data` on the host must still be restricted, and its backups must be protected as account credentials.

When using bind mounts, create the host directories first and ensure that the container user can read, write, and enter them. Continuously monitor `/downloads` capacity, permissions, and mount state.

### Backup

A backup must include both `/data` and `/downloads`. The commands below stop the application before creating two archives from the current container mounts:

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

`vidharbor-data.tgz` contains Cookie login credentials and potentially plaintext proxy credentials. `vidharbor-downloads.tgz` contains downloaded media. Both archives must be treated as sensitive data, and the `/data` backup must be protected as account credentials. To restore, stop the application and extract the archives into empty `/data` and `/downloads` mounts respectively. Never replace the SQLite file while the application is running.

### Upgrade

Complete a backup before upgrading. In a quick-deployment environment, run:

```sh
docker compose pull
docker compose up -d
docker compose ps
```

In a local development environment, run:

```sh
git pull --ff-only
docker compose up --build -d
docker compose ps
```

Database migrations run automatically at startup. The project does not guarantee that an older version can read a database migrated by a newer version, so rolling back the code also requires restoring the pre-upgrade `/data` backup.

## Failure Handling

- If music search returns no matches, try a different keyword or service. A `MUSIC_SEARCH_FAILED` response means the request failed. Try again later.
- If a music download fails, check availability of the full recording, account access and read permissions on the mounted credential file.
- A failed channel check records the reason and leaves other channels unaffected.
- A failed named proxy never switches automatically to direct mode; direct mode never searches for a proxy.
- A failed download does not affect other tasks or overwrite an existing archive directory or file.
- After a service restart, unfinished downloads are marked Interrupted, while unfinished initial syncs and channel checks are marked Failed. None retry automatically.
- If a file is missing or deletion fails, the database record is retained and an explicit error is returned, avoiding a deleted record with unknown file state.
- Check task details for disk space, permission, archive path or media validation errors. Verify the NAS mount before use. A writable local directory alone cannot confirm that files reach the NAS.

Currently unavailable: automatic downloads, automatic retries, external push notifications, notification deletion, channel URL changes, remote Cookie validity checks, proxy pools, and secure public-internet access.

## Local Verification

The default tests are fully offline. They use temporary SQLite databases, temporary download directories, and fake yt-dlp/FFmpeg executables. They never access the public internet or use real proxy credentials.

Native builds require Node.js 24 and Go 1.25 or later. Docker builds include the Go toolchain.

```sh
(cd music && go test ./...)
npm ci
npm test -- --run --maxWorkers=1
npm run build
```

Real-site smoke tests are not part of the default test suite. Before upgrading pinned yt-dlp, FFmpeg, the Node.js base image, or native dependencies, verify YouTube and Bilibili channel metadata; single resources from YouTube, Bilibili, X, Facebook, and Douyin; WeChat Channels share links with a Yuanbao Cookie configured; downloads requiring FFmpeg merges; atomic archiving; and proxy and direct paths on each target CPU architecture and deployment network.

## Project Documentation

- [Build and publish Docker images locally (Chinese)](https://github.com/apanly/VidHarbor/blob/main/docs/release.md). Run checks locally. Pushing source changes does not update the GHCR `latest` tag.
- Documentation index: `docs/README.md`
- Contributing guide: `CONTRIBUTING.md`
- Security policy: `SECURITY.md`
- Changelog: `CHANGELOG.md`

## References

WeChat Channels resolution draws on the following open-source projects. Revisit them when adding other platforms or changing the resolution approach:

- [samni728/WechatVideoDL](https://github.com/samni728/WechatVideoDL): A self-hosted WeChat Channels share-link service that drives Yuanbao through a headless browser to obtain the `finder-preview` URL and capture the real video URL. It first proposed resolving through Yuanbao.
- [firefiy99/yingjie](https://github.com/firefiy99/yingjie): An Android video extraction tool that uses the Yuanbao web endpoint to obtain `exportId` and `generalToken`, then calls the `finder-preview` endpoint for the direct video URL.
- [ltaoo/wx_channels_download](https://github.com/ltaoo/wx_channels_download): A WeChat Channels downloader whose `pkg/scraper/wxchannels/yuanbao.go` implements Yuanbao resolution and `get_feed_info` as two plain HTTP requests, which confirmed that this project does not need a browser.

## License

Copyright (C) 2026 VidHarbor contributors.

VidHarbor is licensed under the GNU Affero General Public License v3.0, SPDX identifier `AGPL-3.0-only`. If you modify this project and provide it to users over a network, you must make the complete source code of that version available to those users as required by the license. Refer to `LICENSE` for the definitive rights and obligations.
