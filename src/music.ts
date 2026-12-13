import { execFile } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { open, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { BusinessError } from './errors.js';
import { isArchiveVideoId } from './filesystem.js';
import { YtDlpTaskCancellationError } from './yt-dlp-task-cancellation.js';

const run = promisify(execFile);
const executable = fileURLToPath(new URL('../dist/vidharbor-music', import.meta.url));
const songPages = {
  kuwo: 'https://www.kuwo.cn/play_detail/',
  migu: 'https://music.migu.cn/v3/music/song/',
  kugou: 'https://www.kugou.com/song/#hash=',
  netease: 'https://music.163.com/#/song?id=',
};

interface Recording {
  readonly source: keyof typeof songPages;
  readonly id: string;
  readonly name: string;
  readonly artist: string;
  readonly album: string;
  readonly duration: number;
  readonly lossless?: 'available' | 'unavailable' | 'unknown';
  readonly extra?: Record<string, string>;
}

export interface MusicTrack extends Recording {
  readonly alternatives?: Recording[];
}

export function songPage(track: Recording): string {
  return songPages[track.source] + track.id;
}

function isTrack(value: unknown, source: unknown): value is Recording {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof source === 'string' && item.source === source && Object.hasOwn(songPages, source)
    && isArchiveVideoId(item.id) && typeof item.name === 'string' && item.name.trim() !== ''
    && typeof item.artist === 'string' && typeof item.album === 'string'
    && typeof item.duration === 'number' && Number.isSafeInteger(item.duration) && item.duration > 0;
}

function sameVersion(a: Recording, b: Recording): boolean {
  return a.source !== b.source && a.name === b.name && !!a.artist.trim() && a.artist === b.artist
    && !!a.album.trim() && a.album === b.album && Math.abs(a.duration - b.duration) <= 2;
}

export function parseMusicJob(platform: string, value: unknown): MusicTrack {
  if (!isTrack(value, platform.slice('music:'.length))) {
    throw new BusinessError('PERSISTENCE_ERROR', 'invalid music task');
  }
  const song: MusicTrack = value;
  if (song.alternatives !== undefined && (!Array.isArray(song.alternatives)
    || !song.alternatives.every((item) => isTrack(item, item?.source) && sameVersion(song, item)))) {
    throw new BusinessError('PERSISTENCE_ERROR', 'invalid alternative recording');
  }
  return song;
}

// Bind a selection to the exact server-side result. Repeating the same query
// can return a different recording or an empty page. No account data is included.
const selectionKey = randomBytes(32);

function signSelection(payload: string): string {
  return createHmac('sha256', selectionKey).update(payload).digest('base64url');
}

export function musicResult(track: MusicTrack) {
  const { source, id, artist, album, duration, name } = track;
  const states = [track, ...(track.alternatives ?? [])].map((item) => item.lossless);
  const lossless = states.includes('available') ? 'available'
    : states.every((state) => state === 'unavailable') ? 'unavailable' : 'unknown';
  // Availability is a search-time observation, not part of the persisted selection.
  const payload = Buffer.from(JSON.stringify(track, (key, value) => key === 'lossless' ? undefined : value)).toString('base64url');
  const selection = payload + '.' + signSelection(payload);
  return {
    source, id, artist, album, duration, name, selection, lossless,
    ...(track.alternatives && { alternateSources: track.alternatives.map((item) => item.source) }),
  };
}

export function selectedTrack(input: unknown): MusicTrack {
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 1
    || !('selection' in input) || typeof input.selection !== 'string') {
    throw new BusinessError('VALIDATION_ERROR', 'expected one music selection');
  }
  const [payload, signature, ...rest] = input.selection.split('.');
  if (!payload || !signature || rest.length) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid music selection');
  }
  const expected = Buffer.from(signSelection(payload));
  const received = Buffer.from(signature);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid music selection, search again');
  }
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as MusicTrack;
}

export async function searchMusic(input: unknown): Promise<MusicTrack[]> {
  if (!input || typeof input !== 'object') {
    throw new BusinessError('VALIDATION_ERROR', 'invalid music request');
  }
  const { source, query } = input as Record<string, unknown>;
  if (typeof source !== 'string' || (source !== 'all' && !Object.hasOwn(songPages, source))
    || typeof query !== 'string' || !query.trim() || query.length > 120 || query.includes('\0')
    || Object.keys(input).length !== 2) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid music request');
  }
  if (source !== 'all') return searchProvider(source, query.trim());

  const results = await Promise.allSettled(Object.keys(songPages).map((s) => searchProvider(s, query.trim())));
  const lists = results.flatMap((r) => r.status === 'fulfilled' ? [r.value] : []);
  if (!lists.some((list) => list.length) && lists.length < results.length) {
    throw new BusinessError('MUSIC_SEARCH_FAILED', 'music search failed');
  }
  return mergeRecordings(lists);
}

// Keep service priority within each version, and rank versions by their best search position.
function mergeRecordings(lists: Recording[][]): MusicTrack[] {
  const groups: { rank: number; track: MusicTrack }[] = [];
  for (const list of lists) {
    for (const [rank, song] of list.entries()) {
      const group = groups.find(({ track }) => sameVersion(track, song));
      if (!group) {
        groups.push({ rank, track: song });
        continue;
      }
      const { track } = group;
      if (track.alternatives?.some((item) => item.source === song.source)) continue;
      group.rank = Math.min(group.rank, rank);
      group.track = { ...track, alternatives: [...(track.alternatives ?? []), song] };
    }
  }
  return groups.sort((a, b) => a.rank - b.rank).map(({ track }) => track);
}

async function searchProvider(source: string, query: string): Promise<Recording[]> {
  let results: unknown;
  try {
    const { stdout } = await run(executable, ['search', source, query.trim()], { timeout: 24_000 });
    results = JSON.parse(stdout);
  } catch {
    throw new BusinessError('MUSIC_SEARCH_FAILED', 'music search failed');
  }
  if (!Array.isArray(results) || !results.every((song) => isTrack(song, source)
    && (song.lossless === 'available' || song.lossless === 'unavailable' || song.lossless === 'unknown'))) {
    throw new BusinessError('MUSIC_SEARCH_FAILED', 'invalid music search response');
  }
  return results;
}

class SourceError extends Error {}

async function fetchAudio(track: Recording, cwd: string, signal: AbortSignal) {
  try {
    await run(executable, ['download', track.source, JSON.stringify(track)], { cwd, signal, timeout: 300_000 });
  } catch (error) {
    if (signal.aborted) throw new YtDlpTaskCancellationError();
    // The helper's raw errors and arguments may contain signed URLs.
    switch ((error as { code?: number }).code) {
      case 10: throw new SourceError('当前版本未提供可下载的无损音频，请更换版本或检查账号权限。');
      case 11: throw new SourceError('音源请求失败，请检查网络或稍后重试。');
      case 12: throw new SourceError('音源未返回 FLAC 文件，请更换版本。');
      case 13: throw new Error('无法读取音乐账号授权文件，请检查文件内容和权限。');
      default: throw new Error('音乐下载程序执行失败，请检查运行环境和临时目录写入权限。');
    }
  }
}

export async function downloadMusic(track: MusicTrack, cwd: string, signal: AbortSignal) {
  const { alternatives = [], ...first } = track;
  let song = first;
  let index = 0;
  while (true) {
    try {
      await fetchAudio(song, cwd, signal);
      const path = await archiveMusicFile(song, track.id, cwd, signal);
      return { path, song };
    } catch (error) {
      if (signal.aborted) throw new YtDlpTaskCancellationError();
      const next = alternatives[index++];
      if (!(error instanceof SourceError) || !next) throw error;
      song = next;
      await rm(join(cwd, 'source.flac'), { force: true });
      await rm(join(cwd, track.id + '.flac'), { force: true });
    }
  }
}

// Kuwo appends a 15- or 30-byte trailer after the last FLAC frame.
// Only trim the observed markers and require a matching decoded PCM checksum.
async function prepareFlac(source: Recording['source'], path: string) {
  const file = await open(path, 'r+');
  try {
    const header = Buffer.alloc(42);
    if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length
      || header.toString('ascii', 0, 4) !== 'fLaC' || (header[4]! & 127) !== 0 || header.readUIntBE(5, 3) !== 34)
      throw new SourceError('FLAC 文件头不完整。');
    const bits = ((header.readUInt16BE(20) >> 4) & 31) + 1;
    const md5 = header.toString('hex', 26, 42);
    if ((bits !== 16 && bits !== 24) || /^0+$/.test(md5)) throw new SourceError('无法验证无损音频的完整性。');
    if (source === 'kuwo') {
      const size = (await file.stat()).size;
      const tail = Buffer.alloc(30);
      await file.read(tail, 0, 30, size - 30);
      if (tail.toString('hex', 15) === 'f000ff0f44444048463c360e55fff0') await file.truncate(size - 15);
      else if (tail.toString('hex', 0, 12) === 'f000ff0f4740384048463c36'
        && tail.toString('hex', 26) === '0e55fff0') await file.truncate(size - 30);
    }
    return { bits, md5 };
  } finally {
    await file.close();
  }
}

// Keep the original FLAC packets. Decode once for length and integrity checks.
async function archiveMusicFile(track: Recording, id: string, cwd: string, signal: AbortSignal): Promise<string> {
  const output = './' + id + '.flac';
  const path = join(cwd, 'source.flac');
  const check = track.source === 'kuwo' || track.source === 'migu'
    ? await prepareFlac(track.source, path) : undefined;
  try {
    const { stdout, stderr } = await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-xerror', '-progress', 'pipe:1',
      '-f', 'flac', '-i', 'source.flac',
      '-map', '0:a:0', '-c:a', 'copy', '-metadata', 'title=' + track.name,
      '-metadata', 'artist=' + track.artist, '-metadata', 'album=' + track.album, output,
      '-map', '0:a:0', ...(check ? ['-c:a', 'pcm_s' + check.bits + 'le', '-f', 'md5', 'pipe:2'] : ['-f', 'null', '-']),
    ], { cwd, signal, timeout: 120_000 });
    const duration = Number([...stdout.matchAll(/^out_time_us=(\d+)$/gm)].at(-1)?.[1]) / 1_000_000;
    if ((check && stderr.trim() !== 'MD5=' + check.md5) || !Number.isFinite(duration)
      || Math.abs(duration - track.duration) > (track.source === 'migu' ? 2 : 1)) {
      throw new SourceError('音频校验值或时长不符，请更换版本。');
    }
  } catch (error) {
    if (signal.aborted) throw new YtDlpTaskCancellationError();
    if (error instanceof SourceError) throw error;
    throw new Error('FLAC 解码或写入失败，请检查音频与存储空间。');
  }
  await unlink(path);
  return join(cwd, output);
}
