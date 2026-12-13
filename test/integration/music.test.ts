import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openDatabase, type DatabaseConnection } from '../../src/db/client.js';
import { migrateDatabase } from '../../src/db/migrate.js';
import { loadConfig } from '../../src/config.js';
import { DownloadWorker } from '../../src/download-worker.js';
import { matchesMusicFileId, musicFileId } from '../../src/music-archive.js';
import {
  downloadMusic,
  musicResult,
  searchMusic,
  selectedTrack,
  type MusicTrack,
} from '../../src/music.js';
import {
  createMusicDownload,
  getDownloadFile,
  retryDownload,
  deleteDownload,
  listDownloadFolders,
  moveDownload,
  recoverDeletingDownloads,
} from '../../src/services/download.js';
import { YtDlpTaskManager } from '../../src/yt-dlp-task-manager.js';

vi.mock('../../src/music.js', async (original) => {
  const module = await original<typeof import('../../src/music.js')>();
  return { ...module, downloadMusic: vi.fn() };
});

const track: MusicTrack = {
  source: 'kugou',
  id: 'abc123',
  artist: '测试歌手',
  name: '单曲',
  album: '专辑',
  duration: 180,
  extra: { sq_hash: 'abc456' },
};
const input = { selection: musicResult(track).selection };

it.each([
  { source: 'unknown', query: 'song' },
  { source: 'kugou', query: '   ' },
  { source: 'netease', query: 'a'.repeat(121) },
  { source: 'qq', query: 'song' },
  { source: 'kugou', query: 'song', url: 'https://example.org/' },
])('rejects invalid music search %j before spawning a process', async (body) => {
  await expect(searchMusic(body)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
});

it('preserves the original track and rejects changed results or arbitrary URLs', () => {
  expect(selectedTrack(input)).toEqual(track);
  const [, signature] = input.selection.split('.');
  const other = Buffer.from(JSON.stringify({ ...track, id: '../file' })).toString('base64url');
  for (const body of [
    null,
    {},
    { selection: other + '.' + signature },
    { selection: input.selection + '.x' },
    { ...input, url: 'https://example.org/song' },
    { selection: 'x.' + '中'.repeat(43) },
  ]) {
    expect(() => selectedTrack(body)).toThrow();
  }
});

describe('music queue', () => {
  let db: DatabaseConnection;
  let root: string;
  let worker: DownloadWorker;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'vidharbor-music-'));
    db = openDatabase(join(root, 'test.sqlite'));
    migrateDatabase(db);
    worker = new DownloadWorker(db, new YtDlpTaskManager('unused', 1, (message) => message));
    vi.mocked(downloadMusic).mockImplementation(async (song, cwd) => {
      const file = join(cwd, song.id + '.flac');
      await writeFile(file, 'fixture');
      return { path: file, song };
    });
  });
  afterEach(async () => {
    await worker.waitForIdle();
    db.close();
    await rm(root, { recursive: true });
    vi.resetAllMocks();
  });

  it('records the actual service and blocks resubmission through the original selection', async () => {
    const other = { ...track, source: 'migu' as const, id: '600908000006785071' };
    const selected = { ...track, alternatives: [other] };
    vi.mocked(downloadMusic).mockImplementationOnce(async (song, cwd) => {
      const file = join(cwd, song.id + '.flac');
      await writeFile(file, 'fixture');
      return { path: file, song: other };
    });
    const body = { selection: musicResult(selected).selection };
    const task = await createMusicDownload(db, root, body, worker);
    await worker.waitForIdle();
    expect(db.prepare('SELECT platform, platform_video_id, source_url FROM downloads').get()).toEqual({
      platform: 'music:migu', platform_video_id: other.id,
      source_url: 'https://music.migu.cn/v3/music/song/' + other.id,
    });
    const file = await getDownloadFile(db, root, task.id);
    await file.handle.close();
    expect(file.filename).toBe(track.id + '.flac');
    await expect(createMusicDownload(db, root, body, worker)).rejects.toMatchObject({
      code: 'DOWNLOAD_ALREADY_EXISTS',
    });
  });

  it('rejects an unsigned selection before creating a task', async () => {
    await expect(createMusicDownload(db, root, { id: track.id }, worker)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(downloadMusic).not.toHaveBeenCalled();
  });

  it('archives a selected track once using the normal queue and file endpoint', async () => {
    const job = await createMusicDownload(db, root, input, worker);
    await worker.waitForIdle();
    expect(job.title).toBe('测试歌手 - 单曲');
    const file = await getDownloadFile(db, root, job.id);
    expect(file.path).toMatch(/\/Music\/1\/abc123\.flac$/);
    await file.handle.close();
    expect(await readFile(file.path, 'utf8')).toBe('fixture');
    expect(db.prepare('SELECT platform, source_url, thumbnail_path FROM downloads').get()).toEqual({
      platform: 'music:kugou',
      source_url: 'https://www.kugou.com/song/#hash=abc123',
      thumbnail_path: null,
    });
    await expect(createMusicDownload(db, root, input, worker)).rejects.toMatchObject({
      code: 'DOWNLOAD_ALREADY_EXISTS',
    });
    expect(downloadMusic).toHaveBeenCalledTimes(1);
  });

  it('retries with the original track after a failed lossless download', async () => {
    vi.mocked(downloadMusic).mockRejectedValueOnce(new Error('lossless unavailable'));
    const job = await createMusicDownload(db, root, input, worker);
    await worker.waitForIdle();
    expect(db.prepare('SELECT status, output_path FROM downloads').get()).toEqual({
      status: 'failed',
      output_path: null,
    });
    await retryDownload(db, root, job.id, worker);
    await worker.waitForIdle();
    expect(vi.mocked(downloadMusic).mock.calls[1]?.[0]).toEqual(track);
    const file = await getDownloadFile(db, root, job.id);
    await file.handle.close();
    expect(file.filename).toBe('abc123.flac');
  });

  describe('dedicated monthly library', () => {
    const november = new Date(2026, 10, 30, 23, 59);
    const december = new Date(2026, 11, 1, 0, 1);
    let videos: string;
    let library: string;
    beforeEach(async () => {
      videos = join(root, 'downloads');
      library = join(root, 'music');
      await mkdir(videos);
      await mkdir(library);
    });

    it('only accepts the old pre-link identity for reads when Linux reports ctime as birth time', async () => {
      const path = join(library, 'song.flac');
      await writeFile(path, 'audio');
      const file = await stat(path, { bigint: true });
      const write = 1700000000000000000n;
      const link = write + 5_000_000n;
      const finished = new Date(Number(link / 1_000_000n) + 1).toISOString();
      Object.assign(file, { birthtimeNs: write, mtimeNs: write, ctimeNs: write });
      const preLink = musicFileId(file);
      Object.assign(file, { birthtimeNs: link, ctimeNs: link });
      expect(matchesMusicFileId(file, preLink, finished)).toBe(true);
      expect(matchesMusicFileId(file, preLink)).toBe(false);
      expect(matchesMusicFileId(file, musicFileId(file))).toBe(true);
      for (const changes of [
        { birthtimeNs: write - 1n }, { ino: file.ino + 1n }, { size: file.size + 1n },
        { mtimeNs: write + 1n }, { birthtimeNs: link + 2_000_000n, ctimeNs: link + 2_000_000n },
      ]) {
        const changed = Object.assign(Object.create(file), changes);
        expect(matchesMusicFileId(changed, preLink, finished)).toBe(false);
      }
    });

    it('archives and deletes MP3 under its real extension in both layouts', async () => {
      vi.mocked(downloadMusic).mockImplementation(async (song, cwd) => {
        const path = join(cwd, song.id + '.mp3');
        await writeFile(path, 'MP3');
        return { path, song };
      });
      for (const mount of [library, undefined]) {
        const job = await createMusicDownload(db, videos, input, worker, mount, november);
        await worker.waitForIdle();
        const file = await getDownloadFile(db, videos, job.id, mount);
        await file.handle.close();
        expect(file.filename).toBe(mount ? '测试歌手 - 单曲.mp3' : 'abc123.mp3');
        expect(file.path).toContain(mount ? '/202611/' : '/Music/' + job.id + '/');
        await deleteDownload(db, videos, job.id, mount);
        await expect(stat(file.path)).rejects.toMatchObject({ code: 'ENOENT' });
      }
    });

    it('uses the creation month across retry and keeps older downloads readable', async () => {
      vi.mocked(downloadMusic).mockRejectedValueOnce(new Error('network failure'));
      const job = await createMusicDownload(db, videos, input, worker, library, november);
      await worker.waitForIdle();
      await expect(retryDownload(db, videos, job.id, worker, december)).rejects.toMatchObject({
        code: 'DOWNLOAD_ROOT_NOT_CONFIGURED',
      });
      await retryDownload(db, videos, job.id, worker, december, undefined, library);
      await worker.waitForIdle();
      const file = await getDownloadFile(db, videos, job.id, library);
      expect(file.filename).toBe('测试歌手 - 单曲.flac');
      expect(file.path.endsWith('/music/202611/' + file.filename)).toBe(true);
      await file.handle.close();
      expect(await readdir(videos)).toEqual([]);
      expect(listDownloadFolders(db)).toEqual([]);
      expect(db.prepare('SELECT created_at FROM downloads').pluck().get()).toBe(
        november.toISOString(),
      );
      const other = { selection: musicResult({ ...track, id: 'dec', name: '十二月' }).selection };
      const next = await createMusicDownload(db, videos, other, worker, library, december);
      await worker.waitForIdle();
      expect(await readdir(join(library, '202612'))).toEqual(['测试歌手 - 十二月.flac']);
      await expect(
        moveDownload(db, videos, next.id, { targetSubdirectory: 'other' }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      const old = await createMusicDownload(
        db,
        videos,
        { selection: musicResult({ ...track, id: 'old' }).selection },
        worker,
      );
      await worker.waitForIdle();
      const legacy = await getDownloadFile(db, videos, old.id, library);
      expect(legacy.path).toContain('/downloads/Music/');
      await legacy.handle.close();
      await deleteDownload(db, videos, old.id, library);
      await deleteDownload(db, videos, job.id, library);
      expect(await readdir(join(library, '202611'))).toEqual([]);
    });

    it('never overwrites same-name songs or removes other files in the month', async () => {
      const month = join(library, '202611');
      await mkdir(month);
      const old = join(month, '测试歌手 - 单曲.flac');
      await writeFile(old, 'personal');
      const failed = await createMusicDownload(db, videos, input, worker, library, november);
      await worker.waitForIdle();
      expect(db.prepare('SELECT status, failure_reason FROM downloads').get()).toMatchObject({
        status: 'failed',
        failure_reason: expect.stringContaining('already exists'),
      });
      await deleteDownload(db, videos, failed.id, library);
      const other = { selection: musicResult({ ...track, name: '新歌/现场' }).selection };
      const job = await createMusicDownload(db, videos, other, worker, library, november);
      await worker.waitForIdle();
      expect(await readdir(month)).toContain('测试歌手 - 新歌_现场.flac');
      db.prepare("UPDATE downloads SET status='deleting' WHERE id=?").run(job.id);
      await recoverDeletingDownloads(db, videos, library);
      expect(await readdir(month)).toEqual(['测试歌手 - 单曲.flac']);
      expect(await readFile(old, 'utf8')).toBe('personal');
    });

    it('refuses replaced files and month symlinks inside the library', async () => {
      await mkdir(join(library, 'Beyond'));
      await symlink('Beyond', join(library, '202611'));
      const job = await createMusicDownload(db, videos, input, worker, library, november);
      await worker.waitForIdle();
      expect(await readdir(join(library, 'Beyond'))).toEqual([]);
      await rm(join(library, '202611'));
      await retryDownload(db, videos, job.id, worker, december, undefined, library);
      await worker.waitForIdle();
      const file = await getDownloadFile(db, videos, job.id, library);
      await file.handle.close();
      await rename(file.path, file.path + '.bak');
      await writeFile(file.path, 'private');
      await expect(getDownloadFile(db, videos, job.id, library)).rejects.toMatchObject({
        code: 'DOWNLOAD_FILE_UNAVAILABLE',
      });
      await expect(deleteDownload(db, videos, job.id, library)).rejects.toMatchObject({
        code: 'DOWNLOAD_FILE_UNAVAILABLE',
      });
      expect(await readFile(file.path, 'utf8')).toBe('private');
    });

    it('fails before enqueue when the dedicated root is missing, nested or relative', async () => {
      expect(() => loadConfig({ MUSIC_MOUNT_PATH: 'music' })).toThrow('absolute');
      expect(loadConfig({ MUSIC_MOUNT_PATH: library }).musicMountPath).toBe(library);
      await expect(
        createMusicDownload(db, videos, input, worker, join(root, 'missing')),
      ).rejects.toMatchObject({ code: 'DOWNLOAD_ROOT_UNAVAILABLE' });
      await expect(createMusicDownload(db, videos, input, worker, videos)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(downloadMusic).not.toHaveBeenCalled();
    });
  });
});
