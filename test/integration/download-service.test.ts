import { saveProxyRule, deleteProxyRule, matchProxyRule } from '../../src/services/proxy-rules.js';
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openDatabase, type DatabaseConnection } from '../../src/db/client.js';
import { migrateDatabase } from '../../src/db/migrate.js';
import type { BusinessError } from '../../src/errors.js';
import { CookieAuthorizationService } from '../../src/services/cookie-authorization.js';
import {
  createChannelDownloads,
  createDirectDownload,
  cancelDownload,
  getDownloadFile,
  previewDirectDownload,
  retryDownload,
  moveDownload,
  listDownloadFolders,
  deleteDownload,
  type DownloadQueue,
  type QueuedDownload,
} from '../../src/services/download.js';
import { resolveWeixinVideo } from '../../src/weixin.js';
import { YtDlpTaskManager } from '../../src/yt-dlp-task-manager.js';

vi.mock('../../src/weixin.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/weixin.js')>();
  return { ...actual, resolveWeixinVideo: vi.fn() };
});

const NOW = new Date('2026-07-17T11:20:00.000Z');
const PROXY_URL = 'http://alice:secret@proxy.example:8080';
const FIRST_VIDEO_ID = 'aB_12-cD345';
const SECOND_VIDEO_ID = 'eF_67-gH890';
const GENERIC_VIDEO_ID = 'generic-123456789';
const GENERIC_VIDEO_URL = `https://media.example/videos/${GENERIC_VIDEO_ID}`;
const WEIXIN_VIDEO_ID = 'AVIerfY9nv';
const WEIXIN_VIDEO_URL = `https://weixin.qq.com/sph/${WEIXIN_VIDEO_ID}`;
const COOKIE_DIRECT_CASES = [
  ['youtube', 'https://www.youtube.com/watch?v=yt-cookie', 'yt-cookie'],
  ['bilibili', 'https://www.bilibili.com/video/BVcookie12345', 'BVcookie12345'],
  ['x', 'https://x.com/user/status/123456789', 'x-cookie'],
  ['facebook', 'https://www.facebook.com/watch/?v=123456789', 'facebook-cookie'],
  ['douyin', 'https://www.douyin.com/video/123456789', 'douyin-cookie'],
] as const;

const DEFAULT_ADVANCED_OPTIONS = {
  mediaType: 'video',
  format: null,
  quality: null,
  codec: null,
  writeSubtitles: false,
  splitChapters: false,
  timeRangeStart: null,
  timeRangeEnd: null,
} as const;

function directInput(
  url: string,
  proxyId: number | null,
  targetSubdirectory: string | null = null,
) {
  return {
    url,
    proxyId,
    advancedOptions: DEFAULT_ADVANCED_OPTIONS,
    targetSubdirectory,
  };
}

let sandbox: string;
let downloadRoot: string;
let executablePath: string;
let database: DatabaseConnection;
let queued: QueuedDownload[];
let queue: DownloadQueue;
let taskManager: YtDlpTaskManager;

async function installFakeYtDlp(): Promise<void> {
  executablePath = join(sandbox, 'fake-yt-dlp.mjs');
  await writeFile(
    executablePath,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
const url = args.at(-1);
const cookieIndex = args.indexOf('--cookies');
const cookiePath = cookieIndex === -1 ? undefined : args[cookieIndex + 1];
const cookieCases = ${JSON.stringify(COOKIE_DIRECT_CASES)};
for (const [platform, expectedUrl, id] of cookieCases) {
  if (url === expectedUrl && cookiePath?.endsWith(\`\${platform}.cookies.txt\`)) {
    process.stdout.write(JSON.stringify({
      extractor_key: platform === 'x' ? 'Twitter' : platform,
      id,
      title: \`\${platform} cookie title\`
    }) + '\\n');
    process.exit(0);
  }
}
if (url === 'https://www.youtube.com/watch?v=${FIRST_VIDEO_ID}' || url === 'https://youtu.be/${FIRST_VIDEO_ID}') {
  process.stdout.write(JSON.stringify({
    extractor_key: 'Youtube',
    id: '${FIRST_VIDEO_ID}',
    title: 'Direct title',
    upload_date: '20260716',
    webpage_url: url,
    live_status: 'not_live'
  }) + '\\n');
  process.exit(0);
}
if (url === 'https://www.youtube.com/watch?v=${SECOND_VIDEO_ID}' || url === 'https://youtu.be/${SECOND_VIDEO_ID}') {
  process.stdout.write(JSON.stringify({
    extractor_key: 'Youtube',
    id: '${SECOND_VIDEO_ID}',
    title: '',
    upload_date: '20260716',
    webpage_url: url,
    live_status: 'not_live'
  }) + '\\n');
  process.exit(0);
}
if (url === '${GENERIC_VIDEO_URL}') {
  process.stdout.write(JSON.stringify({
    extractor_key: 'Generic',
    id: '${GENERIC_VIDEO_ID}',
    title: 'Generic title',
    duration: 125.2
  }) + '\\n');
  process.exit(0);
}
process.stderr.write('probe failed for http://alice:secret@proxy.example:8080');
process.exit(3);
`,
    'utf8',
  );
  await chmod(executablePath, 0o755);
}

function insertProxy(name = 'office'): number {
  const result = database
    .prepare(
      `INSERT INTO proxies (name, proxy_url, created_at, updated_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(name, PROXY_URL, NOW.toISOString(), NOW.toISOString());
  return Number(result.lastInsertRowid);
}

function insertChannel(proxyId: number | null): number {
  const result = database
    .prepare(
      `INSERT INTO channels (
        platform, platform_channel_id, source_url, custom_name,
        custom_name_key, proxy_id, check_interval_minutes,
        initial_synced_at, created_at, updated_at
      ) VALUES ('youtube', 'UC-downloads', 'https://www.youtube.com/@downloads',
                'Saved channel', 'saved channel', ?, NULL, ?, ?, ?)`,
    )
    .run(proxyId, NOW.toISOString(), NOW.toISOString(), NOW.toISOString());
  return Number(result.lastInsertRowid);
}

function insertVideo(
  channelId: number,
  platformVideoId: string,
  title: string,
  publishedDate: string,
): number {
  const result = database
    .prepare(
      `INSERT INTO videos (
        channel_id, platform, platform_video_id, title, published_date,
        source_url, discovery_kind, discovered_at
      ) VALUES (?, 'youtube', ?, ?, ?, ?, 'historical', ?)`,
    )
    .run(
      channelId,
      platformVideoId,
      title,
      publishedDate,
      `https://www.youtube.com/watch?v=${platformVideoId}`,
      NOW.toISOString(),
    );
  return Number(result.lastInsertRowid);
}

function downloadRows(): unknown[] {
  return database.prepare('SELECT * FROM downloads ORDER BY id').all();
}

function insertPendingFolderRow(
  platformVideoId: string,
  targetSubdirectory: string | null,
): number {
  const result = database
    .prepare(
      `INSERT INTO downloads (
        source_type, source_url, platform, platform_video_id, title,
        network_mode, archive_layout, status, target_subdirectory, created_at
      ) VALUES (
        'direct', ?, 'generic', ?, ?, 'direct', 'download_directory',
        'pending', ?, ?
      )`,
    )
    .run(
      `https://media.example/${platformVideoId}`,
      platformVideoId,
      `Folder ${platformVideoId}`,
      targetSubdirectory,
      NOW.toISOString(),
    );
  return Number(result.lastInsertRowid);
}

async function insertCompletedArchive(
  platformVideoId: string,
  targetSubdirectory: string | null,
): Promise<{
  readonly id: number;
  readonly outputPath: string;
  readonly directory: string;
}> {
  const result = database
    .prepare(
      `INSERT INTO downloads (
        source_type, source_url, platform, platform_video_id, title,
        network_mode, archive_layout, status, output_path, output_size_bytes,
        target_subdirectory, created_at, finished_at
      ) VALUES (
        'direct', ?, 'generic', ?, ?, 'direct', 'download_directory',
        'completed', ?, 5, ?, ?, ?
      )`,
    )
    .run(
      `https://media.example/${platformVideoId}`,
      platformVideoId,
      `Archived ${platformVideoId}`,
      join(downloadRoot, 'pending-path'),
      targetSubdirectory,
      NOW.toISOString(),
      NOW.toISOString(),
    );
  const id = Number(result.lastInsertRowid);
  const realDownloadRoot = await realpath(downloadRoot);
  const directory = join(
    realDownloadRoot,
    targetSubdirectory ?? '',
    String(id),
  );
  await mkdir(directory, { recursive: true });
  const outputPath = join(directory, `${platformVideoId}.mp4`);
  await writeFile(outputPath, 'media');
  database
    .prepare(
      'UPDATE downloads SET output_path = ?, output_size_bytes = ? WHERE id = ?',
    )
    .run(outputPath, Buffer.byteLength('media'), id);
  return { id, outputPath, directory };
}

function expectSingleConcurrentSuccess(
  results: readonly PromiseSettledResult<unknown>[],
): void {
  expect(
    results.filter((result) => result.status === 'fulfilled'),
  ).toHaveLength(1);
  const rejected = results.filter(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  );
  expect(rejected).toHaveLength(1);
  expect(rejected[0]?.reason).toMatchObject({ code: 'DOWNLOAD_ALREADY_EXISTS' });
}

async function expectBusinessError(
  operation: Promise<unknown>,
  code: BusinessError['code'],
): Promise<void> {
  await expect(operation).rejects.toMatchObject({ code });
}

function cookieText(domain: string): string {
  return `# Netscape HTTP Cookie File\n.${domain}\tTRUE\t/\tTRUE\t1816784715\tauth_token\tvalue\n`;
}

async function saveCookie(
  service: CookieAuthorizationService,
  platform: string,
  domain: string,
): Promise<void> {
  await service.createConfiguration(platform, Readable.from([cookieText(domain)]));
}

async function configuredYuanbaoCookies(): Promise<CookieAuthorizationService> {
  const service = new CookieAuthorizationService(join(sandbox, 'cookies'));
  await service.initialize();
  await saveCookie(service, 'yuanbao', 'yuanbao.tencent.com');
  return service;
}

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'vidharbor-download-service-'));
  downloadRoot = join(sandbox, 'downloads');
  await mkdir(downloadRoot);
  await installFakeYtDlp();
  database = openDatabase(join(sandbox, 'vidharbor.sqlite'));
  migrateDatabase(database);
  queued = [];
  queue = {
    enqueue: (download) => queued.push(download),
    cancel: async () => undefined,
  };
  taskManager = new YtDlpTaskManager(executablePath, 1, (message) => message);
  vi.mocked(resolveWeixinVideo).mockReset();
  vi.mocked(resolveWeixinVideo).mockResolvedValue({
    platform: 'weixin',
    platformVideoId: WEIXIN_VIDEO_ID,
    title: 'Weixin description',
    authorNickname: 'Weixin Author',
    videoUrl: 'https://finder.video.example/video.mp4',
  });
});

afterEach(async () => {
  try {
    database.close();
  } catch {
    // A persistence-boundary test may already have closed the connection.
  }
  await rm(sandbox, { recursive: true, force: true });
});

describe('download creation service', () => {
  it('creates a Bilibili channel download with the persisted platform', async () => {
    const channelResult = database.prepare(
      `INSERT INTO channels (
        platform, extractor, platform_channel_id, source_url, custom_name,
        custom_name_key, proxy_id, check_interval_minutes,
        initial_synced_at, created_at, updated_at
      ) VALUES ('bilibili', 'BilibiliSpaceVideo', '3985676',
        'https://space.bilibili.com/3985676', 'Bilibili UP', 'bilibili up',
        NULL, NULL, ?, ?, ?)`,
    ).run(NOW.toISOString(), NOW.toISOString(), NOW.toISOString());
    const channelId = Number(channelResult.lastInsertRowid);
    const videoResult = database.prepare(
      `INSERT INTO videos (
        channel_id, platform, platform_video_id, title, published_date,
        source_url, discovery_kind, discovered_at
      ) VALUES (?, 'bilibili', 'BV13x41117TL', 'Bilibili video', '2026-07-18',
        'https://www.bilibili.com/video/BV13x41117TL', 'historical', ?)`,
    ).run(channelId, NOW.toISOString());

    await expect(createChannelDownloads(
      database,
      downloadRoot,
      [Number(videoResult.lastInsertRowid)],
      queue,
      NOW,
    )).resolves.toEqual([
      expect.objectContaining({ title: 'Bilibili video', sourceType: 'channel' }),
    ]);
    expect(queued).toEqual([
      expect.objectContaining({
        sourceUrl: 'https://www.bilibili.com/video/BV13x41117TL',
        platformVideoId: 'BV13x41117TL',
      }),
    ]);
    expect(downloadRows()).toEqual([
      expect.objectContaining({ platform: 'bilibili', platform_video_id: 'BV13x41117TL' }),
    ]);
  });

  it('uses selected channel authorization cookies for channel downloads', async () => {
    const cookieDirectory = join(sandbox, 'cookies');
    const cookieAuthorizationService = new CookieAuthorizationService(cookieDirectory);
    await cookieAuthorizationService.initialize();
    await saveCookie(cookieAuthorizationService, 'youtube', 'youtube.com');
    const channelResult = database.prepare(
      `INSERT INTO channels (
        platform, platform_channel_id, source_url, custom_name,
        custom_name_key, proxy_id, authorization_platform,
        check_interval_minutes, initial_synced_at, created_at, updated_at
      ) VALUES ('youtube', 'UC-downloads', 'https://www.youtube.com/@downloads',
                'Saved channel', 'saved channel', NULL, 'youtube', NULL, ?, ?, ?)`,
    ).run(NOW.toISOString(), NOW.toISOString(), NOW.toISOString());
    const videoId = insertVideo(
      Number(channelResult.lastInsertRowid),
      FIRST_VIDEO_ID,
      'Authorized channel video',
      '2026-07-16',
    );

    await createChannelDownloads(
      database,
      downloadRoot,
      [videoId],
      queue,
      NOW,
      'channel',
      cookieAuthorizationService,
    );

    expect(queued[0]?.cookieFilePath).toBe(join(cookieDirectory, 'youtube.cookies.txt'));
  });

  it('creates a channel batch atomically and enqueues proxy-bearing jobs in request order', async () => {
    const proxyId = insertProxy();
    const channelId = insertChannel(proxyId);
    const firstId = insertVideo(channelId, FIRST_VIDEO_ID, 'First title', '2025-12-31');
    const secondId = insertVideo(channelId, SECOND_VIDEO_ID, 'Second title', '2026-01-01');

    await expect(
      createChannelDownloads(
        database,
        downloadRoot,
        [secondId, firstId],
        queue,
        NOW,
      ),
    ).resolves.toEqual([
      expect.objectContaining({
        id: expect.any(Number),
        sourceType: 'channel',
        title: 'Second title',
        status: 'pending',
        networkMode: 'proxy',
        proxyName: 'office',
      }),
      expect.objectContaining({
        id: expect.any(Number),
        sourceType: 'channel',
        title: 'First title',
        status: 'pending',
        networkMode: 'proxy',
        proxyName: 'office',
      }),
    ]);

    expect(queued.map((job) => job.platformVideoId)).toEqual([
      SECOND_VIDEO_ID,
      FIRST_VIDEO_ID,
    ]);
    expect(queued.map((job) => job.proxyUrl)).toEqual([PROXY_URL, PROXY_URL]);
    const realDownloadRoot = await realpath(downloadRoot);
    expect(queued.map((job) => job.downloadRoot)).toEqual([
      realDownloadRoot,
      realDownloadRoot,
    ]);
    expect(downloadRows()).toEqual([
      expect.objectContaining({
        platform_video_id: SECOND_VIDEO_ID,
        proxy_name: 'office',
        network_mode: 'proxy',
        status: 'pending',
      }),
      expect.objectContaining({
        platform_video_id: FIRST_VIDEO_ID,
        proxy_name: 'office',
        network_mode: 'proxy',
        status: 'pending',
      }),
    ]);
    expect(downloadRows().map((row) => row.proxy_url_snapshot)).toEqual([
      PROXY_URL,
      PROXY_URL,
    ]);
  });

  it('allows channel downloads to override the channel proxy and snapshots the selected proxy', async () => {
    const channelProxyId = insertProxy('channel-proxy');
    const overrideProxyId = insertProxy('override-proxy');
    const channelId = insertChannel(channelProxyId);
    const videoId = insertVideo(channelId, FIRST_VIDEO_ID, 'First title', '2026-07-16');

    const [download] = await createChannelDownloads(
      database,
      downloadRoot,
      [videoId],
      queue,
      NOW,
      overrideProxyId,
    );

    database
      .prepare('UPDATE proxies SET name = ?, proxy_url = ? WHERE id = ?')
      .run('changed-proxy', 'http://changed.example:8080', overrideProxyId);
    database
      .prepare('UPDATE channels SET proxy_id = NULL WHERE id = ?')
      .run(channelId);

    expect(download).toMatchObject({
      networkMode: 'proxy',
      proxyName: 'override-proxy',
    });
    expect(downloadRows()).toEqual([
      expect.objectContaining({
        network_mode: 'proxy',
        proxy_name: 'override-proxy',
      }),
    ]);
    expect(queued).toEqual([
      expect.objectContaining({
        proxyUrl: PROXY_URL,
      }),
    ]);
  });

  it('allows channel downloads to override the channel proxy with direct', async () => {
    const proxyId = insertProxy('channel-proxy');
    const channelId = insertChannel(proxyId);
    const videoId = insertVideo(channelId, FIRST_VIDEO_ID, 'First title', '2026-07-16');

    const [download] = await createChannelDownloads(
      database,
      downloadRoot,
      [videoId],
      queue,
      NOW,
      null,
    );

    expect(download).toMatchObject({
      networkMode: 'direct',
      proxyName: null,
    });
    expect(queued).toEqual([
      expect.not.objectContaining({
        proxyUrl: expect.any(String),
      }),
    ]);
  });

  it('rejects duplicate or partially unknown channel video IDs without writes or queue notifications', async () => {
    const channelId = insertChannel(null);
    const videoId = insertVideo(channelId, FIRST_VIDEO_ID, 'First title', '2026-07-16');

    await expectBusinessError(
      createChannelDownloads(database, downloadRoot, [videoId, videoId], queue, NOW),
      'VALIDATION_ERROR',
    );
    await expectBusinessError(
      createChannelDownloads(database, downloadRoot, [videoId, 999], queue, NOW),
      'VIDEO_NOT_FOUND',
    );

    expect(downloadRows()).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('rolls back every channel record when persistence fails during a batch', async () => {
    const channelId = insertChannel(null);
    const firstId = insertVideo(channelId, FIRST_VIDEO_ID, 'First title', '2026-07-16');
    const secondId = insertVideo(channelId, SECOND_VIDEO_ID, 'Second title', '2026-07-16');
    database.exec(`
      CREATE TRIGGER fail_second_download BEFORE INSERT ON downloads
      WHEN NEW.platform_video_id = '${SECOND_VIDEO_ID}'
      BEGIN SELECT RAISE(ABORT, 'forced failure'); END
    `);

    await expectBusinessError(
      createChannelDownloads(database, downloadRoot, [firstId, secondId], queue, NOW),
      'PERSISTENCE_ERROR',
    );

    expect(downloadRows()).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('selects the most specific domain, including direct exceptions and exact label boundaries', () => {
    const first = insertProxy('first');
    const second = insertProxy('second');
    saveProxyRule(database, { domains: ['mobile.x.com'], proxyId: null });
    saveProxyRule(database, { domains: ['x.com', 'twitter.com'], proxyId: first });
    saveProxyRule(database, { domains: ['live.mobile.x.com'], proxyId: second });
    const match = (host: string) => matchProxyRule(database, 'https://' + host + '/x.com');
    expect(match('X.COM')).toBe(first);
    expect(match('www.twitter.com:443')).toBe(first);
    expect(match('www.x.com.')).toBe(first);
    expect(match('notx.com')).toBeNull();
    expect(match('x.com.example.org')).toBeNull();
    expect(match('mobile.x.com')).toBeNull();
    expect(match('www.mobile.x.com')).toBeNull();
    expect(match('live.mobile.x.com')).toBe(second);
  });

  it('uses the selected proxy for the metadata probe, download and retry, keeping manual overrides', async () => {
    const proxyId = insertProxy();
    const input = { ...directInput(GENERIC_VIDEO_URL, null), proxyId: 'auto' };
    expect(await previewDirectDownload(database, taskManager, input)).toMatchObject({ proxyName: null });
    const rule = saveProxyRule(database, { domains: ['media.example'], proxyId });
    const manual = await previewDirectDownload(database, taskManager, directInput(GENERIC_VIDEO_URL, null));
    expect(manual).not.toHaveProperty('proxyName');
    const url = 'http://new.example:9191';
    database.prepare('UPDATE proxies SET name = ?, proxy_url = ? WHERE id = ?').run('changed', url, proxyId);
    await writeFile(executablePath, `#!/usr/bin/env node
const index = process.argv.indexOf('--proxy');
if (index < 0 || process.argv[index + 1] !== '${url}') process.exit(1);
console.log(JSON.stringify({ extractor_key: 'Generic', id: '${GENERIC_VIDEO_ID}', title: 'Example' }));
`);
    const preview = await previewDirectDownload(database, taskManager, input);
    expect(preview.proxyName).toBe('changed');
    expect(JSON.stringify(preview)).not.toContain(url);
    const job = await createDirectDownload(database, taskManager, downloadRoot, input, queue, NOW);
    expect(job).toMatchObject({ networkMode: 'proxy', proxyName: 'changed' });
    expect(queued[0]?.proxyUrl).toBe(url);
    deleteProxyRule(database, rule.id);
    database.prepare("UPDATE downloads SET status='failed', failure_reason='test' WHERE id=?").run(job.id);
    await retryDownload(database, downloadRoot, job.id, queue, NOW);
    expect(queued[1]?.proxyUrl).toBe(url);
  });

  it('keeps explicit direct and explicit proxy selections independent of auto routing', async () => {
    const proxyId = insertProxy();
    const rule = saveProxyRule(database, { domains: ['media.example'], proxyId });
    const job = await createDirectDownload(database, taskManager, downloadRoot,
      directInput(GENERIC_VIDEO_URL, null), queue, NOW);
    expect(job.networkMode).toBe('direct');
    expect(queued[0]).not.toHaveProperty('proxyUrl');
    saveProxyRule(database, { domains: ['youtu.be'], proxyId: null }, rule.id);
    const other = await createDirectDownload(database, taskManager, downloadRoot,
      directInput(`https://youtu.be/${FIRST_VIDEO_ID}`, proxyId), queue, NOW);
    expect(other.networkMode).toBe('proxy');
    expect(queued[1]?.proxyUrl).toBe(PROXY_URL);
  });

  it('probes a generic HTTPS video, persists its extractor, and snapshots the selected proxy', async () => {
    const proxyId = insertProxy();

    const result = await createDirectDownload(
      database,
      taskManager,
      downloadRoot,
      directInput(GENERIC_VIDEO_URL, proxyId),
      queue,
      NOW,
    );

    expect(result).toMatchObject({
      sourceType: 'direct',
      title: 'Generic title',
      status: 'pending',
      networkMode: 'proxy',
      proxyName: 'office',
    });
    expect(database.prepare('SELECT COUNT(*) FROM channels').pluck().get()).toBe(0);
    expect(downloadRows()).toEqual([
      expect.objectContaining({
        source_type: 'direct',
        channel_id: null,
        video_id: null,
        source_url: GENERIC_VIDEO_URL,
        platform: 'generic',
        platform_video_id: GENERIC_VIDEO_ID,
        title: 'Generic title',
        published_date: null,
        duration_seconds: 126,
        proxy_name: 'office',
      }),
    ]);
    const realDownloadRoot = await realpath(downloadRoot);
    expect(queued).toEqual([
      expect.objectContaining({
        downloadId: result.id,
        sourceUrl: GENERIC_VIDEO_URL,
        platformVideoId: GENERIC_VIDEO_ID,
        proxyUrl: PROXY_URL,
        downloadRoot: realDownloadRoot,
      }),
    ]);
    expect(taskManager.getSnapshot()).toEqual([
      expect.objectContaining({
        type: 'metadata_probe',
        status: 'succeeded',
      }),
    ]);

    database
      .prepare(
        `UPDATE downloads
         SET status = 'failed', failure_reason = 'network error',
             progress_percent = 42.5, speed_text = '1.2MiB/s', eta_seconds = 17,
             exit_code = 3, finished_at = ?
         WHERE id = ?`,
      )
      .run(NOW.toISOString(), result.id);
    queued = [];
    queue = {
      enqueue: (download) => queued.push(download),
      cancel: async () => undefined,
    };

    await retryDownload(database, downloadRoot, result.id, queue, NOW);

    expect(queued[0]?.sourceUrl).toBe(GENERIC_VIDEO_URL);
    expect(database
      .prepare(
        `SELECT status, progress_percent, speed_text, eta_seconds, exit_code
         FROM downloads WHERE id = ?`,
      )
      .get(result.id)).toEqual({
      status: 'pending',
      progress_percent: null,
      speed_text: null,
      eta_seconds: null,
      exit_code: null,
    });
  });

  it('previews a Weixin share URL through the dedicated resolver', async () => {
    const proxyId = insertProxy();
    const cookieAuthorizationService = await configuredYuanbaoCookies();

    const preview = await previewDirectDownload(
      database,
      taskManager,
      directInput(WEIXIN_VIDEO_URL, proxyId, 'chosen'),
      cookieAuthorizationService,
    );

    expect(preview).toEqual({
      platform: 'weixin',
      platformVideoId: WEIXIN_VIDEO_ID,
      title: 'Weixin description',
      durationSeconds: null,
      suggestedSubdirectory: 'Weixin Author',
      targetSubdirectory: 'chosen',
    });
    expect(resolveWeixinVideo).toHaveBeenCalledWith({
      shareUrl: WEIXIN_VIDEO_URL,
      cookieFilePath: join(sandbox, 'cookies', 'yuanbao.cookies.txt'),
      proxyUrl: PROXY_URL,
    });
    expect(taskManager.getSnapshot()).toEqual([]);
    expect(downloadRows()).toEqual([]);
  });

  it('creates a Weixin download with only the persisted Weixin contract', async () => {
    const proxyId = insertProxy();
    const cookieAuthorizationService = await configuredYuanbaoCookies();

    const result = await createDirectDownload(
      database,
      taskManager,
      downloadRoot,
      directInput(WEIXIN_VIDEO_URL, proxyId, 'chosen'),
      queue,
      NOW,
      cookieAuthorizationService,
    );

    expect(result).toMatchObject({
      sourceType: 'direct',
      title: 'Weixin description',
      durationSeconds: null,
    });
    expect(database.prepare(
      `SELECT platform, platform_video_id, source_url, title,
              proxy_url_snapshot, target_subdirectory, advanced_options_json
       FROM downloads WHERE id = ?`,
    ).get(result.id)).toEqual({
      platform: 'weixin',
      platform_video_id: WEIXIN_VIDEO_ID,
      source_url: WEIXIN_VIDEO_URL,
      title: 'Weixin description',
      proxy_url_snapshot: PROXY_URL,
      target_subdirectory: 'chosen',
      advanced_options_json: null,
    });
    expect(queued).toEqual([
      expect.objectContaining({
        sourceUrl: WEIXIN_VIDEO_URL,
        platformVideoId: WEIXIN_VIDEO_ID,
        proxyUrl: PROXY_URL,
        weixinCookieFilePath: join(
          sandbox,
          'cookies',
          'yuanbao.cookies.txt',
        ),
      }),
    ]);
    expect(queued[0]).not.toHaveProperty('cookieFilePath');
    expect(queued[0]).not.toHaveProperty('advancedOptions');
    expect(taskManager.getSnapshot()).toEqual([]);
  });

  it('rejects a duplicate Weixin video after dedicated resolution', async () => {
    const cookieAuthorizationService = await configuredYuanbaoCookies();
    const input = directInput(WEIXIN_VIDEO_URL, null);
    await createDirectDownload(
      database,
      taskManager,
      downloadRoot,
      input,
      queue,
      NOW,
      cookieAuthorizationService,
    );

    await expect(
      previewDirectDownload(
        database,
        taskManager,
        input,
        cookieAuthorizationService,
      ),
    ).rejects.toMatchObject({ code: 'DOWNLOAD_ALREADY_EXISTS' });
  });

  it('requires configured Yuanbao cookies for Weixin downloads', async () => {
    const cookieAuthorizationService = new CookieAuthorizationService(
      join(sandbox, 'cookies'),
    );
    await cookieAuthorizationService.initialize();

    await expect(
      previewDirectDownload(
        database,
        taskManager,
        directInput(WEIXIN_VIDEO_URL, null),
        cookieAuthorizationService,
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Yuanbao cookie configuration is not configured',
    });
    expect(resolveWeixinVideo).not.toHaveBeenCalled();
    expect(taskManager.getSnapshot()).toEqual([]);
  });

  it('rejects non-default advanced options for Weixin downloads', async () => {
    const cookieAuthorizationService = await configuredYuanbaoCookies();

    await expect(
      previewDirectDownload(
        database,
        taskManager,
        {
          ...directInput(WEIXIN_VIDEO_URL, null),
          advancedOptions: {
            ...DEFAULT_ADVANCED_OPTIONS,
            writeSubtitles: true,
          },
        },
        cookieAuthorizationService,
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Weixin video downloads do not support advanced options',
    });
    expect(resolveWeixinVideo).not.toHaveBeenCalled();
  });

  it.each([
    'https://weixin.qq.com/not-a-share',
    `https://channels.weixin.qq.com/sph/${WEIXIN_VIDEO_ID}`,
  ])('rejects unsupported Weixin URL %s without probing it', async (url) => {
    await expect(
      previewDirectDownload(database, taskManager, directInput(url, null)),
    ).rejects.toMatchObject({ code: 'NOT_A_VIDEO_URL' });
    expect(resolveWeixinVideo).not.toHaveBeenCalled();
    expect(taskManager.getSnapshot()).toEqual([]);
  });

  it('retries a Weixin download with the dedicated Cookie marker', async () => {
    const cookieAuthorizationService = await configuredYuanbaoCookies();
    const result = database.prepare(
      `INSERT INTO downloads (
        source_type, source_url, platform, platform_video_id, title,
        network_mode, proxy_name, proxy_url_snapshot, target_subdirectory,
        advanced_options_json, status, failure_reason, created_at, finished_at
      ) VALUES (
        'direct', ?, 'weixin', ?, 'Weixin description', 'proxy', 'office', ?, 'chosen',
        NULL, 'failed', 'network error', ?, ?
      )`,
    ).run(
      WEIXIN_VIDEO_URL,
      WEIXIN_VIDEO_ID,
      PROXY_URL,
      NOW.toISOString(),
      NOW.toISOString(),
    );
    const downloadId = Number(result.lastInsertRowid);

    await retryDownload(
      database,
      downloadRoot,
      downloadId,
      queue,
      NOW,
      cookieAuthorizationService,
    );

    expect(queued).toEqual([
      expect.objectContaining({
        downloadId,
        sourceUrl: WEIXIN_VIDEO_URL,
        platformVideoId: WEIXIN_VIDEO_ID,
        proxyUrl: PROXY_URL,
        targetSubdirectory: 'chosen',
        weixinCookieFilePath: join(
          sandbox,
          'cookies',
          'yuanbao.cookies.txt',
        ),
      }),
    ]);
    expect(queued[0]).not.toHaveProperty('cookieFilePath');
    expect(database.prepare('SELECT status FROM downloads WHERE id = ?').pluck()
      .get(downloadId)).toBe('pending');
  });

  it('does not mark a Weixin retry pending without Yuanbao cookies', async () => {
    const result = database.prepare(
      `INSERT INTO downloads (
        source_type, source_url, platform, platform_video_id, title,
        network_mode, status, failure_reason, created_at, finished_at
      ) VALUES (
        'direct', ?, 'weixin', ?, 'Weixin description', 'direct',
        'failed', 'network error', ?, ?
      )`,
    ).run(
      WEIXIN_VIDEO_URL,
      WEIXIN_VIDEO_ID,
      NOW.toISOString(),
      NOW.toISOString(),
    );
    const downloadId = Number(result.lastInsertRowid);

    await expect(
      retryDownload(database, downloadRoot, downloadId, queue, NOW),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Yuanbao cookie configuration is not configured',
    });
    expect(database.prepare('SELECT status FROM downloads WHERE id = ?').pluck()
      .get(downloadId)).toBe('failed');
    expect(queued).toEqual([]);
  });

  it('uses configured same-platform cookies for direct downloads', async () => {
    const cookieDirectory = join(sandbox, 'cookies');
    const cookieAuthorizationService = new CookieAuthorizationService(cookieDirectory);
    await cookieAuthorizationService.initialize();
    await saveCookie(cookieAuthorizationService, 'youtube', 'youtube.com');
    await saveCookie(cookieAuthorizationService, 'bilibili', 'bilibili.com');
    await saveCookie(cookieAuthorizationService, 'x', 'x.com');
    await saveCookie(cookieAuthorizationService, 'facebook', 'facebook.com');
    await saveCookie(cookieAuthorizationService, 'douyin', 'douyin.com');

    for (const [, url] of COOKIE_DIRECT_CASES) {
      await createDirectDownload(
        database,
        taskManager,
        downloadRoot,
        directInput(url, null),
        queue,
        NOW,
        cookieAuthorizationService,
      );
    }

    expect(queued.map((download) => download.cookieFilePath)).toEqual(
      COOKIE_DIRECT_CASES.map(([platform]) =>
        join(cookieDirectory, `${platform}.cookies.txt`),
      ),
    );
  });

  it('returns only a verified completed main file', async () => {
    const result = await createDirectDownload(
      database,
      taskManager,
      downloadRoot,
      directInput(`https://youtu.be/${FIRST_VIDEO_ID}`, null),
      queue,
      NOW,
    );
    await expectBusinessError(
      getDownloadFile(database, downloadRoot, result.id),
      'DOWNLOAD_FILE_UNAVAILABLE',
    );
    await expectBusinessError(
      getDownloadFile(database, downloadRoot, 999),
      'DOWNLOAD_NOT_FOUND',
    );

    const filePath = join(downloadRoot, 'finished.webm');
    await writeFile(filePath, 'media');
    database
      .prepare(
        `UPDATE downloads
         SET status = 'completed', output_path = ?, finished_at = ?
         WHERE id = ?`,
      )
      .run(filePath, NOW.toISOString(), result.id);

    const file = await getDownloadFile(database, downloadRoot, result.id);
    expect(file).toMatchObject({
      path: await realpath(filePath),
      filename: 'finished.webm',
      size: 5,
    });

    const originalPath = join(downloadRoot, 'original.webm');
    const outsidePath = join(sandbox, 'outside.webm');
    await rename(filePath, originalPath);
    await writeFile(outsidePath, 'secret');
    await symlink(outsidePath, filePath);
    await expect(file.handle.readFile({ encoding: 'utf8' })).resolves.toBe('media');
    await file.handle.close();
  });

  it('maps completed-file persistence failures', async () => {
    database.close();

    await expectBusinessError(
      getDownloadFile(database, downloadRoot, 1),
      'PERSISTENCE_ERROR',
    );
  });

  it('rejects unknown proxies and invalid direct metadata without creating records', async () => {
    await expectBusinessError(
      createDirectDownload(
        database,
        taskManager,
        downloadRoot,
        directInput(`https://youtu.be/${FIRST_VIDEO_ID}`, 999),
        queue,
        NOW,
      ),
      'PROXY_NOT_FOUND',
    );
    await expectBusinessError(
      createDirectDownload(
        database,
        taskManager,
        downloadRoot,
        directInput(`https://youtu.be/${SECOND_VIDEO_ID}`, null),
        queue,
        NOW,
      ),
      'VIDEO_METADATA_INVALID',
    );

    expect(downloadRows()).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('maps metadata probe failures without creating a download record', async () => {
    await expectBusinessError(
      createDirectDownload(
        database,
        taskManager,
        downloadRoot,
        directInput('https://example.com/probe-failure', null),
        queue,
        NOW,
      ),
      'VIDEO_FETCH_FAILED',
    );

    expect(downloadRows()).toEqual([]);
    expect(queued).toEqual([]);
    expect(taskManager.getSnapshot()).toEqual([
      expect.objectContaining({
        type: 'metadata_probe',
        status: 'failed',
      }),
    ]);
  });

  it('waits for queue cancellation after marking an active download canceled', async () => {
    const channelId = insertChannel(null);
    const videoId = insertVideo(
      channelId,
      FIRST_VIDEO_ID,
      'First title',
      '2026-07-16',
    );
    const [download] = await createChannelDownloads(
      database,
      downloadRoot,
      [videoId],
      queue,
      NOW,
    );
    if (download === undefined) throw new Error('expected a download');

    let resolveCancellation!: () => void;
    const queueCancellation = new Promise<void>((resolve) => {
      resolveCancellation = resolve;
    });
    let canceledDownloadId: number | undefined;
    queue = {
      enqueue: (queuedDownload) => queued.push(queuedDownload),
      cancel: (downloadId) => {
        canceledDownloadId = downloadId;
        return queueCancellation;
      },
    };

    let settled = false;
    const cancellation = cancelDownload(database, download.id, queue, NOW).then(
      () => {
        settled = true;
      },
    );
    await Promise.resolve();

    expect(canceledDownloadId).toBe(download.id);
    expect(database
      .prepare('SELECT status FROM downloads WHERE id = ?')
      .pluck()
      .get(download.id)).toBe('canceled');
    expect(settled).toBe(false);

    resolveCancellation();
    await cancellation;
    expect(settled).toBe(true);
  });

  it('rejects non-HTTPS URLs before probing or creating records', async () => {
    await expectBusinessError(
      createDirectDownload(
        database,
        taskManager,
        downloadRoot,
        directInput('http://media.example/videos/generic-123456789', null),
        queue,
        NOW,
      ),
      'NOT_A_VIDEO_URL',
    );

    expect(downloadRows()).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('uses the downloads mount path as the download root', async () => {
    const channelId = insertChannel(null);
    const videoId = insertVideo(channelId, FIRST_VIDEO_ID, 'First title', '2026-07-16');

    await createChannelDownloads(database, downloadRoot, [videoId], queue, NOW);

    expect(queued).toHaveLength(1);
    expect(queued[0]?.downloadRoot).toBe(await realpath(downloadRoot));
  });

  it('blocks active, completed, and target-file duplicates but permits explicit recreation after failure', async () => {
    const channelId = insertChannel(null);
    const videoId = insertVideo(channelId, FIRST_VIDEO_ID, 'First title', '2026-07-16');

    const [first] = await createChannelDownloads(
      database,
      downloadRoot,
      [videoId],
      queue,
      NOW,
    );
    await expectBusinessError(
      createChannelDownloads(database, downloadRoot, [videoId], queue, NOW),
      'DOWNLOAD_ALREADY_EXISTS',
    );

    database
      .prepare("UPDATE downloads SET status = 'downloading', started_at = ? WHERE id = ?")
      .run(NOW.toISOString(), first?.id);
    await expectBusinessError(
      createChannelDownloads(database, downloadRoot, [videoId], queue, NOW),
      'DOWNLOAD_ALREADY_EXISTS',
    );

    database
      .prepare("UPDATE downloads SET status = 'running' WHERE id = ?")
      .run(first?.id);
    await expectBusinessError(
      createChannelDownloads(database, downloadRoot, [videoId], queue, NOW),
      'DOWNLOAD_ALREADY_EXISTS',
    );

    database
      .prepare(
        `UPDATE downloads
         SET status = 'failed', failure_reason = 'explicit failure', finished_at = ?
         WHERE id = ?`,
      )
      .run(NOW.toISOString(), first?.id);
    await expect(
      createChannelDownloads(database, downloadRoot, [videoId], queue, NOW),
    ).resolves.toHaveLength(1);

    database
      .prepare(
        `UPDATE downloads
         SET status = 'completed', output_path = ?, failure_reason = NULL,
             finished_at = ?
         WHERE id = (SELECT MAX(id) FROM downloads)`,
      )
      .run(join(downloadRoot, `${FIRST_VIDEO_ID}.mp4`), NOW.toISOString());
    await expectBusinessError(
      createChannelDownloads(database, downloadRoot, [videoId], queue, NOW),
      'DOWNLOAD_ALREADY_EXISTS',
    );

    database.prepare('DELETE FROM downloads').run();
    await expect(createChannelDownloads(database, downloadRoot, [videoId], queue, NOW))
      .resolves.toHaveLength(1);
  });

  it('atomically rejects one of two concurrent channel requests for the same video', async () => {
    const channelId = insertChannel(null);
    const videoId = insertVideo(
      channelId,
      FIRST_VIDEO_ID,
      'First title',
      '2026-07-16',
    );
    const secondDatabase = openDatabase(join(sandbox, 'vidharbor.sqlite'));

    try {
      const results = await Promise.allSettled([
        createChannelDownloads(database, downloadRoot, [videoId], queue, NOW),
        createChannelDownloads(
          secondDatabase,
          downloadRoot,
          [videoId],
          queue,
          NOW,
        ),
      ]);

      expectSingleConcurrentSuccess(results);
      expect(downloadRows()).toHaveLength(1);
      expect(queued).toHaveLength(1);
    } finally {
      secondDatabase.close();
    }
  });

  it('atomically rejects one of two concurrent direct requests for the same video', async () => {
    const secondDatabase = openDatabase(join(sandbox, 'vidharbor.sqlite'));
    const input = directInput(`https://youtu.be/${FIRST_VIDEO_ID}`, null);

    try {
      const results = await Promise.allSettled([
        createDirectDownload(
          database,
          taskManager,
          downloadRoot,
          input,
          queue,
          NOW,
        ),
        createDirectDownload(
          secondDatabase,
          taskManager,
          downloadRoot,
          input,
          queue,
          NOW,
        ),
      ]);

      expectSingleConcurrentSuccess(results);
      expect(downloadRows()).toHaveLength(1);
      expect(queued).toHaveLength(1);
    } finally {
      secondDatabase.close();
    }
  });

  it('rejects a direct duplicate while the existing task is running', async () => {
    const input = directInput(`https://youtu.be/${FIRST_VIDEO_ID}`, null);
    const first = await createDirectDownload(
      database,
      taskManager,
      downloadRoot,
      input,
      queue,
      NOW,
    );
    database
      .prepare("UPDATE downloads SET status = 'running', started_at = ? WHERE id = ?")
      .run(NOW.toISOString(), first.id);

    await expectBusinessError(
      createDirectDownload(
        database,
        taskManager,
        downloadRoot,
        input,
        queue,
        NOW,
      ),
      'DOWNLOAD_ALREADY_EXISTS',
    );

    expect(downloadRows()).toHaveLength(1);
    expect(queued).toHaveLength(1);
  });

  it('persists a valid direct target_subdirectory into the download row', async () => {
    const result = await createDirectDownload(
      database,
      taskManager,
      downloadRoot,
      directInput(GENERIC_VIDEO_URL, null, 'season-01/episode-03'),
      queue,
      NOW,
    );

    expect(
      database
        .prepare('SELECT target_subdirectory FROM downloads WHERE id = ?')
        .get(result.id),
    ).toEqual({ target_subdirectory: 'season-01/episode-03' });
  });

  it('rejects a non-string target_subdirectory without creating a download', async () => {
    await expectBusinessError(
      createDirectDownload(
        database,
        taskManager,
        downloadRoot,
        { ...directInput(GENERIC_VIDEO_URL, null), targetSubdirectory: 123 } as never,
        queue,
        NOW,
      ),
      'VALIDATION_ERROR',
    );
    expect(downloadRows()).toHaveLength(0);
    expect(queued).toHaveLength(0);
  });

  it('rejects an empty-string target_subdirectory', async () => {
    await expectBusinessError(
      createDirectDownload(
        database,
        taskManager,
        downloadRoot,
        directInput(GENERIC_VIDEO_URL, null, ''),
        queue,
        NOW,
      ),
      'VALIDATION_ERROR',
    );
    expect(downloadRows()).toHaveLength(0);
  });

  it('stores a null target_subdirectory for channel downloads', async () => {
    const proxyId = insertProxy();
    const channelId = insertChannel(proxyId);
    const videoId = insertVideo(channelId, 'BV-001', 'Channel video', '2026-07-18');

    const created = await createChannelDownloads(
      database,
      downloadRoot,
      [videoId],
      queue,
      NOW,
    );

    expect(created).toHaveLength(1);
    expect(
      database
        .prepare('SELECT target_subdirectory FROM downloads WHERE id = ?')
        .get(created[0].id),
    ).toEqual({ target_subdirectory: null });
  });

  it('carries target_subdirectory into the retry queue', async () => {
    const result = await createDirectDownload(
      database,
      taskManager,
      downloadRoot,
      directInput(GENERIC_VIDEO_URL, null, 'season-01/episode-03'),
      queue,
      NOW,
    );
    database
      .prepare(
        `UPDATE downloads
         SET status = 'failed', failure_reason = 'network error',
             exit_code = 3, finished_at = ? WHERE id = ?`,
      )
      .run(NOW.toISOString(), result.id);

    queued = [];
    await retryDownload(database, downloadRoot, result.id, queue, NOW);

    expect(queued[0]?.targetSubdirectory).toBe('season-01/episode-03');
  });

  it('rejects a direct input that omits targetSubdirectory', async () => {
    await expectBusinessError(
      createDirectDownload(
        database,
        taskManager,
        downloadRoot,
        {
          url: GENERIC_VIDEO_URL,
          proxyId: null,
          advancedOptions: DEFAULT_ADVANCED_OPTIONS,
        },
        queue,
        NOW,
      ),
      'VALIDATION_ERROR',
    );
    expect(downloadRows()).toHaveLength(0);
    expect(queued).toHaveLength(0);
  });

  it('stores a channel target_subdirectory on every download in the batch', async () => {
    const channelId = insertChannel(null);
    const firstId = insertVideo(channelId, FIRST_VIDEO_ID, 'First title', '2026-07-16');
    const secondId = insertVideo(channelId, SECOND_VIDEO_ID, 'Second title', '2026-07-16');

    const created = await createChannelDownloads(
      database,
      downloadRoot,
      [firstId, secondId],
      queue,
      NOW,
      'channel',
      undefined,
      'season-01/episode-03',
    );

    expect(created).toHaveLength(2);
    expect(
      database
        .prepare(
          'SELECT target_subdirectory FROM downloads WHERE id IN (?, ?) ORDER BY id',
        )
        .all(created[0].id, created[1].id),
    ).toEqual([
      { target_subdirectory: 'season-01/episode-03' },
      { target_subdirectory: 'season-01/episode-03' },
    ]);
    expect(queued.map((job) => job.targetSubdirectory)).toEqual([
      'season-01/episode-03',
      'season-01/episode-03',
    ]);
  });
});

describe('download folder move and subdirectory delete', () => {
  it('moves a completed download directory into a new subdirectory', async () => {
    const archived = await insertCompletedArchive('move-source', null);
    const realDownloadRoot = await realpath(downloadRoot);
    const movedDirectory = join(
      realDownloadRoot,
      'season-01',
      String(archived.id),
    );
    const movedPath = join(movedDirectory, 'move-source.mp4');

    await moveDownload(database, downloadRoot, archived.id, {
      targetSubdirectory: 'season-01',
    });

    expect(
      database
        .prepare(
          'SELECT output_path, target_subdirectory, status FROM downloads WHERE id = ?',
        )
        .get(archived.id),
    ).toEqual({
      output_path: movedPath,
      target_subdirectory: 'season-01',
      status: 'completed',
    });
    await expect(readFile(movedPath, 'utf8')).resolves.toBe('media');
    await expect(access(archived.directory)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('rejects moving onto an existing download directory', async () => {
    const archived = await insertCompletedArchive('move-conflict', null);
    const realDownloadRoot = await realpath(downloadRoot);
    const targetDirectory = join(
      realDownloadRoot,
      'taken',
      String(archived.id),
    );
    await mkdir(targetDirectory, { recursive: true });
    await writeFile(join(targetDirectory, 'existing.mp4'), 'kept');

    await expectBusinessError(
      moveDownload(database, downloadRoot, archived.id, {
        targetSubdirectory: 'taken',
      }),
      'DOWNLOAD_MOVE_TARGET_EXISTS',
    );

    expect(
      database
        .prepare('SELECT output_path, target_subdirectory FROM downloads WHERE id = ?')
        .get(archived.id),
    ).toEqual({
      output_path: archived.outputPath,
      target_subdirectory: null,
    });
    await expect(readFile(archived.outputPath, 'utf8')).resolves.toBe('media');
    await expect(readFile(join(targetDirectory, 'existing.mp4'), 'utf8')).resolves.toBe(
      'kept',
    );
  });

  it('rejects moving onto an existing empty download directory', async () => {
    const archived = await insertCompletedArchive('move-empty-conflict', null);
    const realDownloadRoot = await realpath(downloadRoot);
    const targetDirectory = join(
      realDownloadRoot,
      'taken-empty',
      String(archived.id),
    );
    await mkdir(targetDirectory, { recursive: true });

    await expectBusinessError(
      moveDownload(database, downloadRoot, archived.id, {
        targetSubdirectory: 'taken-empty',
      }),
      'DOWNLOAD_MOVE_TARGET_EXISTS',
    );

    expect(
      database
        .prepare('SELECT output_path, target_subdirectory FROM downloads WHERE id = ?')
        .get(archived.id),
    ).toEqual({
      output_path: archived.outputPath,
      target_subdirectory: null,
    });
    await expect(readFile(archived.outputPath, 'utf8')).resolves.toBe('media');
    await expect(access(targetDirectory)).resolves.toBeUndefined();
    await expect(
      access(join(targetDirectory, 'move-empty-conflict.mp4')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects moving a download that is not completed', async () => {
    const pending = await createDirectDownload(
      database,
      taskManager,
      downloadRoot,
      directInput(GENERIC_VIDEO_URL, null),
      queue,
      NOW,
    );

    await expectBusinessError(
      moveDownload(database, downloadRoot, pending.id, {
        targetSubdirectory: 'season-01',
      }),
      'VALIDATION_ERROR',
    );
  });

  it('lists distinct recent target subdirectories newest first', async () => {
    insertPendingFolderRow('folder-old', 'folder-old');
    insertPendingFolderRow('folder-new', 'folder-new');
    insertPendingFolderRow('folder-old-again', 'folder-old');
    insertPendingFolderRow('folder-null', null);

    expect(listDownloadFolders(database)).toEqual(['folder-old', 'folder-new']);
  });

  it('caps the recent folder list at 20 entries', async () => {
    for (let index = 1; index <= 21; index += 1) {
      insertPendingFolderRow(
        `folder-cap-${String(index).padStart(2, '0')}`,
        `folder-${String(index).padStart(2, '0')}`,
      );
    }

    expect(listDownloadFolders(database)).toEqual(
      Array.from({ length: 20 }, (_, index) =>
        `folder-${String(21 - index).padStart(2, '0')}`,
      ),
    );
  });

  it('deletes a completed download archived under a target subdirectory', async () => {
    const archived = await insertCompletedArchive(
      'delete-subdir',
      'season-01/episode-03',
    );

    await deleteDownload(database, downloadRoot, archived.id);

    expect(
      database.prepare('SELECT id FROM downloads WHERE id = ?').get(archived.id),
    ).toBeUndefined();
    await expect(access(archived.directory)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(access(archived.outputPath)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
