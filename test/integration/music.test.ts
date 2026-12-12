import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openDatabase, type DatabaseConnection } from '../../src/db/client.js';
import { migrateDatabase } from '../../src/db/migrate.js';
import { DownloadWorker } from '../../src/download-worker.js';
import { downloadMusic, musicResult, searchMusic, selectedTrack, type MusicTrack } from '../../src/music.js';
import { createMusicDownload, getDownloadFile, retryDownload } from '../../src/services/download.js';
import { YtDlpTaskManager } from '../../src/yt-dlp-task-manager.js';

vi.mock('../../src/music.js', async (original) => {
  const module = await original<typeof import('../../src/music.js')>();
  return { ...module, downloadMusic: vi.fn() };
});

const track: MusicTrack = {
  source: 'kugou', id: 'abc123', artist: '测试歌手', name: '单曲', album: '专辑', duration: 180,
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
  for (const body of [null, {}, { selection: other + '.' + signature }, { selection: input.selection + '.x' },
    { ...input, url: 'https://example.org/song' }, { selection: 'x.' + '中'.repeat(43) }]) {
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
      return file;
    });
  });
  afterEach(async () => {
    await worker.waitForIdle();
    db.close();
    await rm(root, { recursive: true });
    vi.resetAllMocks();
  });

  it('rejects an unsigned selection before creating a task', async () => {
    await expect(createMusicDownload(db, root, { id: track.id }, worker)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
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
      platform: 'music:kugou', source_url: 'https://www.kugou.com/song/#hash=abc123', thumbnail_path: null,
    });
    await expect(createMusicDownload(db, root, input, worker)).rejects.toMatchObject({ code: 'DOWNLOAD_ALREADY_EXISTS' });
    expect(downloadMusic).toHaveBeenCalledTimes(1);
  });

  it('retries with the original track after a failed lossless download', async () => {
    vi.mocked(downloadMusic).mockRejectedValueOnce(new Error('lossless unavailable'));
    const job = await createMusicDownload(db, root, input, worker);
    await worker.waitForIdle();
    expect(db.prepare('SELECT status, output_path FROM downloads').get()).toEqual({ status: 'failed', output_path: null });
    await retryDownload(db, root, job.id, worker);
    await worker.waitForIdle();
    expect(vi.mocked(downloadMusic).mock.calls[1]?.[0]).toEqual(track);
    const file = await getDownloadFile(db, root, job.id);
    await file.handle.close();
    expect(file.filename).toBe('abc123.flac');
  });
});
