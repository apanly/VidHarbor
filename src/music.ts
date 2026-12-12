import { execFile } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { BusinessError } from './errors.js';
import { isArchiveVideoId } from './filesystem.js';
import { YtDlpTaskCancellationError } from './yt-dlp-task-cancellation.js';

const run = promisify(execFile);
const executable = fileURLToPath(new URL('../dist/vidharbor-music', import.meta.url));
const songPages = {
  kugou: 'https://www.kugou.com/song/#hash=',
  netease: 'https://music.163.com/#/song?id=',
};

export interface MusicTrack {
  readonly source: keyof typeof songPages;
  readonly id: string;
  readonly name: string;
  readonly artist: string;
  readonly album: string;
  readonly duration: number;
  readonly extra?: Record<string, string>;
}

export function songPage(track: MusicTrack): string {
  return songPages[track.source] + track.id;
}

function isTrack(value: unknown, source: string): value is MusicTrack {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return item.source === source && Object.hasOwn(songPages, source)
    && isArchiveVideoId(item.id) && typeof item.name === 'string' && item.name.trim() !== ''
    && typeof item.artist === 'string' && typeof item.album === 'string'
    && typeof item.duration === 'number' && Number.isSafeInteger(item.duration) && item.duration > 0;
}

export function parseMusicJob(platform: string, value: unknown): MusicTrack {
  if (!isTrack(value, platform.slice('music:'.length))) {
    throw new BusinessError('PERSISTENCE_ERROR', 'invalid music task');
  }
  return value;
}

// Bind a selection to the exact server-side result. Repeating the same query
// can return a different recording or an empty page. No account data is included.
const selectionKey = randomBytes(32);

function signSelection(payload: string): string {
  return createHmac('sha256', selectionKey).update(payload).digest('base64url');
}

export function musicResult(track: MusicTrack) {
  const { source, id, artist, album, duration, name } = track;
  const payload = Buffer.from(JSON.stringify(track)).toString('base64url');
  const selection = payload + '.' + signSelection(payload);
  return { source, id, artist, album, duration, name, selection };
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
  if (typeof source !== 'string' || !Object.hasOwn(songPages, source)
    || typeof query !== 'string' || !query.trim() || query.length > 120 || query.includes('\0')
    || Object.keys(input).length !== 2) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid music request');
  }
  let results: unknown;
  try {
    const { stdout } = await run(executable, ['search', source, query.trim()], { timeout: 20_000 });
    results = JSON.parse(stdout);
  } catch {
    throw new BusinessError('MUSIC_SEARCH_FAILED', 'music search failed');
  }
  if (!Array.isArray(results) || !results.every((song) => isTrack(song, source))) {
    throw new BusinessError('MUSIC_SEARCH_FAILED', 'invalid music search response');
  }
  return results;
}

export async function downloadMusic(track: MusicTrack, cwd: string, signal: AbortSignal): Promise<string> {
  try {
    await run(executable, ['download', track.source, JSON.stringify(track)], { cwd, signal, timeout: 300_000 });
  } catch {
    if (signal.aborted) throw new YtDlpTaskCancellationError();
    throw new Error('Lossless audio unavailable. Check the source, account access and connection.');
  }
  return archiveMusicFile(track, cwd, signal);
}

// Decode the entire stream to check its actual duration, and copy the original
// FLAC packets to the tagged output. Never re-encode a lossy source as FLAC.
async function archiveMusicFile(track: MusicTrack, cwd: string, signal: AbortSignal): Promise<string> {
  const output = './' + track.id + '.flac';
  try {
    const { stdout } = await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-xerror', '-progress', 'pipe:1',
      '-f', 'flac', '-i', 'source.flac',
      '-map', '0:a:0', '-c:a', 'copy', '-metadata', 'title=' + track.name,
      '-metadata', 'artist=' + track.artist, '-metadata', 'album=' + track.album, output,
      '-map', '0:a:0', '-f', 'null', '-',
    ], { cwd, signal, timeout: 120_000 });
    const duration = Number([...stdout.matchAll(/^out_time_us=(\d+)$/gm)].at(-1)?.[1]) / 1_000_000;
    // Source durations are reported in whole seconds.
    if (!Number.isFinite(duration) || Math.abs(duration - track.duration) > 1) {
      throw new Error('duration mismatch');
    }
  } catch {
    if (signal.aborted) throw new YtDlpTaskCancellationError();
    throw new Error('Invalid or incomplete FLAC audio');
  }
  await unlink(join(cwd, 'source.flac'));
  return join(cwd, output);
}
