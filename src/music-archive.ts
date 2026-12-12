import type { BigIntStats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';

import { BusinessError } from './errors.js';
import { validateDownloadRoot } from './filesystem.js';
import type { MusicTrack } from './music.js';

export function musicMonth(now: Date): string {
  return String(now.getFullYear()) + String(now.getMonth() + 1).padStart(2, '0');
}

export function musicFilename(track: MusicTrack): string {
  const name = [track.artist.trim(), track.name.trim()]
    .filter(Boolean)
    .join(' - ')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cs}]/gu, '_');
  const filename = name + '.flac';
  if (Buffer.byteLength(filename) > 255) {
    throw new BusinessError('VALIDATION_ERROR', 'music filename exceeds 255 bytes');
  }
  return filename;
}

export async function musicRoot(downloads: string, music: string | undefined): Promise<string> {
  if (!music) throw new BusinessError('DOWNLOAD_ROOT_NOT_CONFIGURED', 'MUSIC_MOUNT_PATH required');
  const root = await validateDownloadRoot(music, music);
  const video = await realpath(downloads);
  if (
    root === '/' ||
    root === video ||
    root.startsWith(video + sep) ||
    video.startsWith(root + sep)
  ) {
    throw new BusinessError('VALIDATION_ERROR', 'music and download roots must be separate');
  }
  return root;
}

// A shared month can contain manually added songs. Never remove a directory or a replacement file.
export function musicFileId(file: BigIntStats): string {
  return [file.ino, file.birthtimeNs, file.mtimeNs, file.size].join(':');
}

export interface MusicFileRow {
  readonly output_path: string | null;
  readonly target_subdirectory: string | null;
  readonly music_file_id: string | null;
  readonly archive_layout: string;
}

export async function checkMusicFile(root: string, row: MusicFileRow): Promise<void> {
  const month = row.target_subdirectory;
  const file = row.output_path;
  if (
    !month ||
    !/^\d{4}(0[1-9]|1[0-2])$/.test(month) ||
    !file ||
    dirname(file) !== join(root, month) ||
    !file.endsWith('.flac')
  ) {
    throw new BusinessError('DOWNLOAD_FILE_UNAVAILABLE', 'music archive path is invalid');
  }
  await checkMusicFileId(file, row.music_file_id);
}

export async function checkMusicFileId(file: string, expected: string | null): Promise<void> {
  const info = await lstat(file, { bigint: true });
  if (!info.isFile() || musicFileId(info) !== expected || (await realpath(file)) !== file) {
    throw new BusinessError('DOWNLOAD_FILE_UNAVAILABLE', 'music archive file has changed');
  }
}
