import { lstat, mkdir, realpath, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import type { DatabaseConnection } from '../db/client.js';
import { matchProxyRule } from './proxy-rules.js';
import { BusinessError } from '../errors.js';
import {
  isArchiveVideoId,
  type ValidatedDownloadFile,
  validateDownloadFile,
  validateDownloadRoot,
  validateTargetSubdirectory,
} from '../filesystem.js';
import { checkMusicFile, musicFilename, musicMonth, musicRoot, type MusicFileRow } from '../music-archive.js';
import { parseMusicJob, selectedTrack, songPage, type MusicTrack } from '../music.js';
import type { YtDlpTaskManager } from '../yt-dlp-task-manager.js';
import {
  isWeixinVideoHost,
  parseWeixinShareUrl,
  resolveWeixinVideo,
} from '../weixin.js';
import type {
  CookieAuthorizationService,
  CookiePlatform,
} from './cookie-authorization.js';

export interface Download {
  readonly id: number;
  readonly sourceType: 'channel' | 'direct';
  readonly title: string;
  readonly status: 'pending';
  readonly outputPath: null;
  readonly failureReason: null;
  readonly progressPercent: number | null;
  readonly speedText: string | null;
  readonly etaSeconds: number | null;
  readonly exitCode: number | null;
  readonly createdAt: string;
  readonly startedAt: null;
  readonly finishedAt: null;
  readonly networkMode: 'direct' | 'proxy';
  readonly proxyName: string | null;
  readonly durationSeconds: number | null;
}

export interface QueuedDownload {
  readonly downloadId: number;
  readonly sourceUrl: string;
  readonly platformVideoId: string;
  readonly downloadRoot: string;
  readonly downloadsMountPath: string;
  readonly proxyUrl?: string;
  readonly cookieFilePath?: string;
  readonly weixinCookieFilePath?: string;
  readonly music?: MusicTrack;
  readonly musicFilename?: string;
  readonly advancedOptions?: DownloadAdvancedOptions;
  readonly targetSubdirectory?: string;
}

export interface DownloadQueue {
  enqueue(download: QueuedDownload): void;
  cancel(downloadId: number): Promise<void>;
}

export interface DownloadFile extends ValidatedDownloadFile {
  readonly filename: string;
}

export interface DownloadAdvancedOptions {
  readonly mediaType: 'video' | 'audio';
  readonly format: string | null;
  readonly quality: string | null;
  readonly codec: string | null;
  readonly writeSubtitles: boolean;
  readonly splitChapters: boolean;
  readonly timeRangeStart: string | null;
  readonly timeRangeEnd: string | null;
}

interface DirectDownloadInput {
  readonly url: string;
  readonly proxyId: 'auto' | number | null;
  readonly advancedOptions: DownloadAdvancedOptions;
  readonly targetSubdirectory: string | null;
}

export interface DirectDownloadPreview {
  readonly proxyName?: string | null;
  readonly platform: string;
  readonly platformVideoId: string;
  readonly title: string;
  readonly durationSeconds: number | null;
  readonly suggestedSubdirectory: string | null;
  readonly targetSubdirectory: string | null;
}

export type ChannelDownloadProxySelection = 'channel' | number | null;

interface ProxySelection {
  readonly networkMode: 'direct' | 'proxy';
  readonly proxyName: string | null;
  readonly proxyUrl?: string;
}

interface ChannelVideoRow {
  readonly video_id: number;
  readonly channel_id: number;
  readonly source_url: string;
  readonly platform: 'youtube' | 'bilibili';
  readonly authorization_platform: 'youtube' | 'bilibili' | null;
  readonly platform_video_id: string;
  readonly title: string;
  readonly published_date: string;
  readonly duration_seconds: number | null;
  readonly proxy_id: number | null;
  readonly proxy_name: string | null;
  readonly proxy_url: string | null;
}

interface PreparedDownload {
  readonly sourceType: 'channel' | 'direct';
  readonly channelId: number | null;
  readonly videoId: number | null;
  readonly sourceUrl: string;
  readonly platform: string;
  readonly platformVideoId: string;
  readonly title: string;
  readonly publishedDate: string | null;
  readonly durationSeconds: number | null;
  readonly networkMode: 'direct' | 'proxy';
  readonly proxyName: string | null;
  readonly proxyUrl?: string;
  readonly cookieFilePath?: string;
  readonly weixinCookieFilePath?: string;
  readonly music?: MusicTrack;
  readonly musicFilename?: string;
  readonly advancedOptions: DownloadAdvancedOptions | null;
  readonly targetSubdirectory: string | null;
  readonly downloadRoot: string;
}

interface RetryDownloadRow {
  readonly archive_layout: string;
  readonly id: number;
  readonly source_type: 'channel' | 'direct';
  readonly source_url: string;
  readonly platform: string;
  readonly authorization_platform: 'youtube' | 'bilibili' | null;
  readonly platform_video_id: string;
  readonly advanced_options_json: string | null;
  readonly proxy_url_snapshot: string | null;
  readonly target_subdirectory: string | null;
}

interface DirectProbe {
  readonly input: DirectDownloadInput;
  readonly proxy: ProxySelection;
  readonly cookieFilePath?: string;
  readonly weixinCookieFilePath?: string;
  readonly metadata: Omit<DirectDownloadPreview, 'targetSubdirectory'>;
}

const DEFAULT_ADVANCED_OPTIONS: DownloadAdvancedOptions = {
  mediaType: 'video',
  format: null,
  quality: null,
  codec: null,
  writeSubtitles: false,
  splitChapters: false,
  timeRangeStart: null,
  timeRangeEnd: null,
};

function persistenceError(): BusinessError {
  return new BusinessError('PERSISTENCE_ERROR', 'download persistence failed');
}

function parseTargetSubdirectory(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new BusinessError('VALIDATION_ERROR', 'invalid direct download input');
  }
  return validateTargetSubdirectory(value);
}

function validateDownloadId(downloadId: number): void {
  if (!Number.isSafeInteger(downloadId) || downloadId < 1) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid download ID');
  }
}

function parseStoredOptions(value: string | null): unknown {
  if (value === null) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    throw persistenceError();
  }
}

function validateVideoIds(videoIds: readonly number[]): void {
  if (videoIds.length === 0) {
    throw new BusinessError('VALIDATION_ERROR', 'video IDs must not be empty');
  }

  const uniqueIds = new Set<number>();
  for (const videoId of videoIds) {
    if (!Number.isSafeInteger(videoId) || videoId < 1) {
      throw new BusinessError('VALIDATION_ERROR', 'invalid video ID');
    }
    if (uniqueIds.has(videoId)) {
      throw new BusinessError('VALIDATION_ERROR', 'duplicate video IDs are not allowed');
    }
    uniqueIds.add(videoId);
  }
}

function parseOptionalString(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.trim() !== value || value === '') {
    throw new BusinessError('VALIDATION_ERROR', 'invalid direct download input');
  }
  return value;
}

function parseAdvancedOptions(value: unknown): DownloadAdvancedOptions {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid direct download input');
  }
  const keys = Object.keys(value);
  const required = [
    'mediaType',
    'format',
    'quality',
    'codec',
    'writeSubtitles',
    'splitChapters',
    'timeRangeStart',
    'timeRangeEnd',
  ];
  if (keys.length !== required.length || required.some((key) => !keys.includes(key))) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid direct download input');
  }
  const record = value as Record<string, unknown>;
  if (
    record.mediaType !== 'video' &&
    record.mediaType !== 'audio'
  ) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid direct download input');
  }
  if (
    typeof record.writeSubtitles !== 'boolean' ||
    typeof record.splitChapters !== 'boolean'
  ) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid direct download input');
  }
  return {
    mediaType: record.mediaType,
    format: parseOptionalString(record.format),
    quality: parseOptionalString(record.quality),
    codec: parseOptionalString(record.codec),
    writeSubtitles: record.writeSubtitles,
    splitChapters: record.splitChapters,
    timeRangeStart: parseOptionalString(record.timeRangeStart),
    timeRangeEnd: parseOptionalString(record.timeRangeEnd),
  };
}

function parseDirectInput(input: unknown): DirectDownloadInput {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid direct download input');
  }
  const keys = Object.keys(input);
  if (
    keys.length !== 4 ||
    !keys.includes('url') ||
    !keys.includes('proxyId') ||
    !keys.includes('advancedOptions') ||
    !keys.includes('targetSubdirectory')
  ) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid direct download input');
  }

  const value = input as Record<string, unknown>;
  if (
    typeof value.url !== 'string' ||
    (value.proxyId !== 'auto' && value.proxyId !== null &&
      (!Number.isSafeInteger(value.proxyId) || (value.proxyId as number) < 1))
  ) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid direct download input');
  }
  validateDirectUrl(value.url);
  return {
    url: value.url,
    proxyId: value.proxyId as DirectDownloadInput['proxyId'],
    advancedOptions: parseAdvancedOptions(value.advancedOptions),
    targetSubdirectory: parseTargetSubdirectory(value.targetSubdirectory),
  };
}

function validateDirectUrl(value: string): void {
  if (value === '' || value.trim() !== value || !value.startsWith('https://')) {
    throw new BusinessError('NOT_A_VIDEO_URL', 'URL must be an HTTPS URL');
  }
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname === '') throw new Error();
  } catch {
    throw new BusinessError('NOT_A_VIDEO_URL', 'URL must be an HTTPS URL');
  }
}

function hostMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function directCookiePlatform(url: string): CookiePlatform | null {
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (hostname === 'youtu.be' || hostMatches(hostname, 'youtube.com')) {
    return 'youtube';
  }
  if (hostMatches(hostname, 'bilibili.com')) return 'bilibili';
  if (hostMatches(hostname, 'x.com') || hostMatches(hostname, 'twitter.com')) {
    return 'x';
  }
  if (hostMatches(hostname, 'facebook.com')) return 'facebook';
  if (hostMatches(hostname, 'douyin.com')) return 'douyin';
  return null;
}

function assertWeixinAdvancedOptions(
  advancedOptions: DownloadAdvancedOptions,
): void {
  for (const key of Object.keys(DEFAULT_ADVANCED_OPTIONS) as Array<
    keyof DownloadAdvancedOptions
  >) {
    if (advancedOptions[key] !== DEFAULT_ADVANCED_OPTIONS[key]) {
      throw new BusinessError(
        'VALIDATION_ERROR',
        'Weixin video downloads do not support advanced options',
      );
    }
  }
}

async function findWeixinCookieFilePath(
  cookieAuthorizationService: CookieAuthorizationService | undefined,
): Promise<string> {
  const cookieFilePath = await cookieAuthorizationService?.findConfiguredFilePath(
    'yuanbao',
  );
  if (cookieFilePath === undefined) {
    throw new BusinessError(
      'VALIDATION_ERROR',
      'Yuanbao cookie configuration is not configured',
    );
  }
  return cookieFilePath;
}

async function findDirectCookieFilePath(
  url: string,
  cookieAuthorizationService: CookieAuthorizationService | undefined,
): Promise<string | undefined> {
  const platform = directCookiePlatform(url);
  return platform === null
    ? undefined
    : await cookieAuthorizationService?.findConfiguredFilePath(platform);
}

async function findRetryCookieFilePath(
  row: RetryDownloadRow,
  cookieAuthorizationService: CookieAuthorizationService | undefined,
): Promise<string | undefined> {
  if (row.source_type === 'direct') {
    return await findDirectCookieFilePath(row.source_url, cookieAuthorizationService);
  }
  return row.authorization_platform === null
    ? undefined
    : await cookieAuthorizationService?.getConfiguredFilePath(
        row.authorization_platform,
      );
}

function suggestDirectSubdirectory(metadata: Record<string, unknown>): string | null {
  for (const key of ['channel', 'uploader']) {
    const value = metadata[key];
    if (typeof value !== 'string' || value.trim() === '') continue;
    try {
      return validateTargetSubdirectory(value);
    } catch (error) {
      if (!(error instanceof BusinessError)) throw error;
      continue;
    }
  }
  return null;
}

function parseDirectVideoMetadata(value: unknown): {
  readonly platform: string;
  readonly platformVideoId: string;
  readonly title: string;
  readonly durationSeconds: number | null;
  readonly suggestedSubdirectory: string | null;
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BusinessError('VIDEO_METADATA_INVALID', 'video metadata must be an object');
  }
  const metadata = value as Record<string, unknown>;
  if (
    typeof metadata.extractor_key !== 'string' ||
    metadata.extractor_key === '' ||
    metadata.extractor_key.trim() !== metadata.extractor_key
  ) {
    throw new BusinessError('VIDEO_METADATA_INVALID', 'video metadata extractor_key is required');
  }
  if (!isArchiveVideoId(metadata.id)) {
    throw new BusinessError('VIDEO_METADATA_INVALID', 'video metadata id is invalid');
  }
  if (typeof metadata.title !== 'string' || metadata.title.trim() === '') {
    throw new BusinessError('VIDEO_METADATA_INVALID', 'video metadata title is required');
  }
  if (metadata.duration !== undefined && (
    typeof metadata.duration !== 'number' ||
    !Number.isFinite(metadata.duration) ||
    metadata.duration < 0 ||
    !Number.isSafeInteger(Math.ceil(metadata.duration))
  )) {
    throw new BusinessError('VIDEO_METADATA_INVALID', 'video metadata duration is invalid');
  }
  return {
    platform: metadata.extractor_key.toLowerCase(),
    platformVideoId: metadata.id,
    title: metadata.title,
    durationSeconds: metadata.duration === undefined ? null : Math.ceil(metadata.duration),
    suggestedSubdirectory: suggestDirectSubdirectory(metadata),
  };
}

function loadProxy(
  database: DatabaseConnection,
  proxyId: number | null,
): ProxySelection {
  if (proxyId === null) {
    return { networkMode: 'direct', proxyName: null };
  }

  try {
    const row = database
      .prepare('SELECT name, proxy_url FROM proxies WHERE id = ?')
      .get(proxyId) as { name: string; proxy_url: string } | undefined;
    if (row === undefined) {
      throw new BusinessError('PROXY_NOT_FOUND', 'proxy not found');
    }
    return {
      networkMode: 'proxy',
      proxyName: row.name,
      proxyUrl: row.proxy_url,
    };
  } catch (error) {
    if (error instanceof BusinessError) {
      throw error;
    }
    throw persistenceError();
  }
}

function loadChannelVideos(
  database: DatabaseConnection,
  videoIds: readonly number[],
): readonly ChannelVideoRow[] {
  try {
    const statement = database.prepare(
      `SELECT v.id AS video_id, v.channel_id, v.source_url, v.platform,
              v.platform_video_id, v.title, v.published_date,
              v.duration_seconds, c.proxy_id, c.authorization_platform,
              p.name AS proxy_name,
              p.proxy_url
       FROM videos v
       JOIN channels c ON c.id = v.channel_id
       LEFT JOIN proxies p ON p.id = c.proxy_id
       WHERE v.id = ?`,
    );
    return videoIds.map((videoId) => {
      const row = statement.get(videoId) as ChannelVideoRow | undefined;
      if (row === undefined) {
        throw new BusinessError('VIDEO_NOT_FOUND', 'video not found');
      }
      if (
        row.proxy_id !== null &&
        (row.proxy_name === null || row.proxy_url === null)
      ) {
        throw new BusinessError('PROXY_NOT_FOUND', 'proxy not found');
      }
      return row;
    });
  } catch (error) {
    if (error instanceof BusinessError) {
      throw error;
    }
    throw persistenceError();
  }
}

function assertNoExistingDownload(
  database: DatabaseConnection,
  platform: string,
  platformVideoId: string,
): void {
  try {
    const existingId = database
      .prepare(
        `SELECT id FROM downloads
         WHERE platform = ? AND platform_video_id = ?
           AND status IN ('pending', 'downloading', 'running', 'completed', 'deleting')
         LIMIT 1`,
      )
      .pluck()
      .get(platform, platformVideoId);
    if (existingId !== undefined) {
      throw new BusinessError(
        'DOWNLOAD_ALREADY_EXISTS',
        platform.startsWith('music:') ? 'a download for this song already exists' : 'a download for this video already exists',
      );
    }
  } catch (error) {
    if (error instanceof BusinessError) {
      throw error;
    }
    throw persistenceError();
  }
}

async function prepareChannelDownloads(
  database: DatabaseConnection,
  downloadsMountPath: string,
  videoIds: readonly number[],
  proxySelection: ChannelDownloadProxySelection,
  cookieAuthorizationService?: CookieAuthorizationService,
  targetSubdirectory: string | null = null,
): Promise<readonly PreparedDownload[]> {
  validateVideoIds(videoIds);
  const validatedTargetSubdirectory =
    targetSubdirectory === null ? null : validateTargetSubdirectory(targetSubdirectory);
  const downloadRoot = await validateDownloadRoot(
    downloadsMountPath,
    downloadsMountPath,
  );
  const rows = loadChannelVideos(database, videoIds);
  const overrideProxy =
    proxySelection === 'channel' ? undefined : loadProxy(database, proxySelection);
  const downloads: PreparedDownload[] = [];

  for (const row of rows) {
    assertNoExistingDownload(database, row.platform, row.platform_video_id);
    const selectedProxy =
      overrideProxy ??
      (row.proxy_id === null
        ? { networkMode: 'direct' as const, proxyName: null }
        : {
            networkMode: 'proxy' as const,
            proxyName: row.proxy_name,
            proxyUrl: row.proxy_url as string,
          });
    const cookieFilePath =
      row.authorization_platform === null
        ? undefined
        : await cookieAuthorizationService?.getConfiguredFilePath(
            row.authorization_platform,
          );
    downloads.push({
      sourceType: 'channel',
      channelId: row.channel_id,
      videoId: row.video_id,
      sourceUrl: row.source_url,
      platform: row.platform,
      platformVideoId: row.platform_video_id,
      title: row.title,
      publishedDate: row.published_date,
      durationSeconds: row.duration_seconds,
      networkMode: selectedProxy.networkMode,
      proxyName: selectedProxy.proxyName,
      ...(selectedProxy.proxyUrl === undefined
        ? {}
        : { proxyUrl: selectedProxy.proxyUrl }),
      ...(cookieFilePath === undefined ? {} : { cookieFilePath }),
      advancedOptions: null,
      targetSubdirectory: validatedTargetSubdirectory,
      downloadRoot,
    });
  }
  return downloads;
}

function insertDownloads(
  database: DatabaseConnection,
  prepared: readonly PreparedDownload[],
  createdAt: string,
): Download[] {
  try {
    database.exec('BEGIN IMMEDIATE');
    const statement = database.prepare(
      `INSERT INTO downloads (
        source_type, channel_id, video_id, source_url, platform,
        platform_video_id, title, published_date, duration_seconds, network_mode,
        proxy_name, proxy_url_snapshot, target_subdirectory, advanced_options_json,
        archive_layout, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    );
    const downloads = prepared.map((value) => {
      assertNoExistingDownload(database, value.platform, value.platformVideoId);
      for (const song of value.music?.alternatives ?? []) {
        assertNoExistingDownload(database, 'music:' + song.source, song.id);
      }
      const options = value.music ?? value.advancedOptions;
      const result = statement.run(
        value.sourceType,
        value.channelId,
        value.videoId,
        value.sourceUrl,
        value.platform,
        value.platformVideoId,
        value.title,
        value.publishedDate,
        value.durationSeconds,
        value.networkMode,
        value.proxyName,
        value.proxyUrl ?? null,
        value.targetSubdirectory,
        options === null ? null : JSON.stringify(options),
        value.musicFilename ? 'monthly_music' : 'download_directory',
        createdAt,
      );
      return toDownload(Number(result.lastInsertRowid), value, createdAt);
    });
    database.exec('COMMIT');
    return downloads;
  } catch (error) {
    try {
      database.exec('ROLLBACK');
    } catch {
      // The transaction may not have started.
    }
    if (error instanceof BusinessError) {
      throw error;
    }
    throw persistenceError();
  }
}

function toDownload(
  id: number,
  value: PreparedDownload,
  createdAt: string,
): Download {
  return {
    id,
    sourceType: value.sourceType,
    title: value.title,
    status: 'pending',
    outputPath: null,
    failureReason: null,
    progressPercent: null,
    speedText: null,
    etaSeconds: null,
    exitCode: null,
    createdAt,
    startedAt: null,
    finishedAt: null,
    networkMode: value.networkMode,
    proxyName: value.proxyName,
    durationSeconds: value.durationSeconds,
  };
}

function enqueueDownloads(
  queue: DownloadQueue,
  downloads: readonly Download[],
  prepared: readonly PreparedDownload[],
  downloadsMountPath: string,
): void {
  for (let index = 0; index < downloads.length; index += 1) {
    const download = downloads[index];
    const value = prepared[index];
    if (download === undefined || value === undefined) {
      throw new Error('download queue input is inconsistent');
    }
    queue.enqueue({
      downloadId: download.id,
      sourceUrl: value.sourceUrl,
      platformVideoId: value.platformVideoId,
      downloadRoot: value.downloadRoot,
      downloadsMountPath,
      ...(value.proxyUrl === undefined ? {} : { proxyUrl: value.proxyUrl }),
      ...(value.cookieFilePath === undefined
        ? {}
        : { cookieFilePath: value.cookieFilePath }),
      ...(value.weixinCookieFilePath === undefined
        ? {}
        : { weixinCookieFilePath: value.weixinCookieFilePath }),
      ...(value.music ? { music: value.music } : {}),
      ...(value.musicFilename ? { musicFilename: value.musicFilename } : {}),
      ...(value.advancedOptions === null
        ? {}
        : { advancedOptions: value.advancedOptions }),
      ...(value.targetSubdirectory === null
        ? {}
        : { targetSubdirectory: value.targetSubdirectory }),
    });
  }
}

export async function createChannelDownloads(
  database: DatabaseConnection,
  downloadsMountPath: string,
  videoIds: readonly number[],
  queue: DownloadQueue,
  now = new Date(),
  proxySelection: ChannelDownloadProxySelection = 'channel',
  cookieAuthorizationService?: CookieAuthorizationService,
  targetSubdirectory: string | null = null,
): Promise<Download[]> {
  const prepared = await prepareChannelDownloads(
    database,
    downloadsMountPath,
    videoIds,
    proxySelection,
    cookieAuthorizationService,
    targetSubdirectory,
  );
  const createdAt = now.toISOString();
  const downloads = insertDownloads(database, prepared, createdAt);
  enqueueDownloads(
    queue,
    downloads,
    prepared,
    downloadsMountPath,
  );
  return downloads;
}

async function probeDirectDownload(
  database: DatabaseConnection,
  taskManager: YtDlpTaskManager,
  input: unknown,
  cookieAuthorizationService?: CookieAuthorizationService,
): Promise<DirectProbe> {
  const directInput = parseDirectInput(input);
  const isWeixin = isWeixinVideoHost(directInput.url);
  if (isWeixin) {
    parseWeixinShareUrl(directInput.url);
    assertWeixinAdvancedOptions(directInput.advancedOptions);
  }
  const proxyId = directInput.proxyId === 'auto'
    ? matchProxyRule(database, directInput.url)
    : directInput.proxyId;
  const proxy = loadProxy(database, proxyId);
  if (isWeixin) {
    const weixinCookieFilePath = await findWeixinCookieFilePath(
      cookieAuthorizationService,
    );
    const resolved = await resolveWeixinVideo({
      shareUrl: directInput.url,
      cookieFilePath: weixinCookieFilePath,
      ...(proxy.proxyUrl === undefined ? {} : { proxyUrl: proxy.proxyUrl }),
    });
    const metadata = {
      platform: 'weixin' as const,
      platformVideoId: resolved.platformVideoId,
      title: resolved.title,
      durationSeconds: null,
      suggestedSubdirectory: suggestDirectSubdirectory({
        uploader: resolved.authorNickname,
      }),
    };
    assertNoExistingDownload(
      database,
      metadata.platform,
      metadata.platformVideoId,
    );
    return {
      input: directInput,
      proxy,
      weixinCookieFilePath,
      metadata,
    };
  }
  const cookieFilePath = await findDirectCookieFilePath(
    directInput.url,
    cookieAuthorizationService,
  );

  let rawMetadata: unknown;
  try {
    rawMetadata = await taskManager.submit({
      type: 'metadata_probe',
      execute: (operations) => operations.fetchVideoMetadata({
        url: directInput.url,
        ...(proxy.proxyUrl === undefined ? {} : { proxyUrl: proxy.proxyUrl }),
        ...(cookieFilePath === undefined ? {} : { cookieFilePath }),
      }),
    }).result;
  } catch (error) {
    throw new BusinessError(
      'VIDEO_FETCH_FAILED',
      error instanceof Error ? error.message : 'video fetch failed',
    );
  }
  const metadata = parseDirectVideoMetadata(rawMetadata);
  assertNoExistingDownload(database, metadata.platform, metadata.platformVideoId);
  return {
    input: directInput,
    proxy,
    ...(cookieFilePath === undefined ? {} : { cookieFilePath }),
    metadata,
  };
}

export async function previewDirectDownload(
  database: DatabaseConnection,
  taskManager: YtDlpTaskManager,
  input: unknown,
  cookieAuthorizationService?: CookieAuthorizationService,
): Promise<DirectDownloadPreview> {
  const probe = await probeDirectDownload(
    database,
    taskManager,
    input,
    cookieAuthorizationService,
  );
  return {
    ...probe.metadata,
    ...(probe.input.proxyId === 'auto' ? { proxyName: probe.proxy.proxyName } : {}),
    targetSubdirectory: probe.input.targetSubdirectory,
  };
}

export async function createDirectDownload(
  database: DatabaseConnection,
  taskManager: YtDlpTaskManager,
  downloadsMountPath: string,
  input: unknown,
  queue: DownloadQueue,
  now = new Date(),
  cookieAuthorizationService?: CookieAuthorizationService,
): Promise<Download> {
  const downloadRoot = await validateDownloadRoot(
    downloadsMountPath,
    downloadsMountPath,
  );
  const probe = await probeDirectDownload(
    database,
    taskManager,
    input,
    cookieAuthorizationService,
  );
  const prepared: PreparedDownload = {
    sourceType: 'direct',
    channelId: null,
    videoId: null,
    sourceUrl: probe.input.url,
    platform: probe.metadata.platform,
    platformVideoId: probe.metadata.platformVideoId,
    title: probe.metadata.title,
    publishedDate: null,
    durationSeconds: probe.metadata.durationSeconds,
    networkMode: probe.proxy.networkMode,
    proxyName: probe.proxy.proxyName,
    ...(probe.proxy.proxyUrl === undefined ? {} : { proxyUrl: probe.proxy.proxyUrl }),
    ...(probe.cookieFilePath === undefined ? {} : { cookieFilePath: probe.cookieFilePath }),
    ...(probe.weixinCookieFilePath === undefined
      ? {}
      : { weixinCookieFilePath: probe.weixinCookieFilePath }),
    advancedOptions:
      probe.metadata.platform === 'weixin' ? null : probe.input.advancedOptions,
    targetSubdirectory: probe.input.targetSubdirectory,
    downloadRoot,
  };
  return enqueueSingle(database, prepared, downloadsMountPath, queue, now);
}

export async function createMusicDownload(
  database: DatabaseConnection,
  downloadsMountPath: string,
  input: unknown,
  queue: DownloadQueue,
  musicMountPath?: string,
  now = new Date(),
): Promise<Download> {
  const music = selectedTrack(input);
  const monthly = musicMountPath !== undefined;
  const downloadRoot = monthly
    ? await musicRoot(downloadsMountPath, musicMountPath)
    : await validateDownloadRoot(downloadsMountPath, downloadsMountPath);
  return enqueueSingle(database, {
    sourceType: 'direct',
    channelId: null,
    videoId: null,
    sourceUrl: songPage(music),
    platform: 'music:' + music.source,
    platformVideoId: music.id,
    title: music.artist + ' - ' + music.name,
    durationSeconds: music.duration,
    publishedDate: null,
    networkMode: 'direct',
    proxyName: null,
    advancedOptions: null,
    music,
    ...(monthly ? { musicFilename: musicFilename(music) } : {}),
    targetSubdirectory: monthly ? musicMonth(now) : 'Music',
    downloadRoot,
  }, downloadRoot, queue, now);
}

function enqueueSingle(
  database: DatabaseConnection,
  prepared: PreparedDownload,
  downloadsMountPath: string,
  queue: DownloadQueue,
  now: Date,
): Download {
  const download = insertDownloads(database, [prepared], now.toISOString())[0];
  if (download === undefined) {
    throw persistenceError();
  }
  enqueueDownloads(
    queue,
    [download],
    [prepared],
    downloadsMountPath,
  );
  return download;
}

export async function getDownloadFile(
  database: DatabaseConnection,
  downloadsMountPath: string,
  downloadId: number,
  musicMountPath?: string,
): Promise<DownloadFile> {
  validateDownloadId(downloadId);
  let row: (MusicFileRow & { status: string; finished_at: string | null }) | undefined;
  try {
    row = database
      .prepare('SELECT status, output_path, archive_layout, target_subdirectory, music_file_id, finished_at FROM downloads WHERE id = ?')
      .get(downloadId) as typeof row;
  } catch {
    throw persistenceError();
  }
  if (row === undefined) {
    throw new BusinessError('DOWNLOAD_NOT_FOUND', 'download not found');
  }
  if (row.status !== 'completed' || row.output_path === null) {
    throw new BusinessError(
      'DOWNLOAD_FILE_UNAVAILABLE',
      'download file unavailable',
    );
  }

  const monthly = row.archive_layout === 'monthly_music';
  const root = monthly ? await musicRoot(downloadsMountPath, musicMountPath) : downloadsMountPath;
  if (monthly) {
    try {
      await checkMusicFile(root, row, row.finished_at ?? undefined);
    } catch (error) {
      if (error instanceof BusinessError) throw error;
      if (isEnoent(error)) throw new BusinessError('DOWNLOAD_FILE_UNAVAILABLE', 'music archive file missing');
      throw new BusinessError('DOWNLOAD_FILE_UNAVAILABLE', 'music archive unavailable');
    }
  }
  const file = await validateDownloadFile(root, root, row.output_path);
  return { ...file, filename: basename(file.path) };
}

export async function getDownloadThumbnail(
  database: DatabaseConnection,
  downloadsMountPath: string,
  downloadId: number,
): Promise<DownloadFile> {
  validateDownloadId(downloadId);
  let path: string | null | undefined;
  try {
    path = database
      .prepare("SELECT thumbnail_path FROM downloads WHERE id = ? AND status = 'completed'")
      .pluck()
      .get(downloadId) as string | null | undefined;
  } catch {
    throw persistenceError();
  }
  if (path === undefined) throw new BusinessError('DOWNLOAD_NOT_FOUND', 'download not found');
  if (path === null) {
    throw new BusinessError('DOWNLOAD_FILE_UNAVAILABLE', 'download thumbnail unavailable');
  }
  const file = await validateDownloadFile(
    downloadsMountPath,
    downloadsMountPath,
    path,
  );
  return { ...file, filename: basename(file.path) };
}

export async function cancelDownload(
  database: DatabaseConnection,
  downloadId: number,
  queue: DownloadQueue,
  now = new Date(),
): Promise<void> {
  validateDownloadId(downloadId);
  if (!Number.isFinite(now.getTime())) {
    throw new BusinessError('VALIDATION_ERROR', 'cancel time is invalid');
  }
  try {
    const exists = database
      .prepare('SELECT id FROM downloads WHERE id = ?')
      .pluck()
      .get(downloadId);
    if (exists === undefined) {
      throw new BusinessError('DOWNLOAD_NOT_FOUND', 'download not found');
    }
    const result = database
      .prepare(
        `UPDATE downloads
         SET status = 'canceled', failure_reason = ?, speed_text = NULL,
             eta_seconds = NULL, finished_at = ?
         WHERE id = ? AND status IN ('pending', 'running', 'downloading')`,
      )
      .run('download canceled by user', now.toISOString(), downloadId);
    if (result.changes === 1) {
      await queue.cancel(downloadId);
    }
  } catch (error) {
    if (error instanceof BusinessError) throw error;
    throw persistenceError();
  }
}

const DELETE_QUARANTINE_DIRECTORY = '.vidharbor-delete';

interface DeletingDownloadRow extends MusicFileRow {
  readonly id: number;
  readonly status: string;
}

function deleteQuarantinePath(downloadRoot: string, downloadId: number): string {
  return join(downloadRoot, DELETE_QUARANTINE_DIRECTORY, String(downloadId));
}

/** Returns true only when this caller owns the completed -> deleting transition. */
function tryMarkDownloadDeleting(
  database: DatabaseConnection,
  downloadId: number,
): boolean {
  try {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = database
        .prepare(
          `UPDATE downloads
           SET status = 'deleting'
           WHERE id = ? AND status = 'completed'`,
        )
        .run(downloadId);
      database.exec('COMMIT');
      return result.changes === 1;
    } catch (error) {
      try {
        database.exec('ROLLBACK');
      } catch {
        // The transaction may not have started.
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof BusinessError) throw error;
    throw persistenceError();
  }
}

function deleteInProgressError(): BusinessError {
  return new BusinessError(
    'DOWNLOAD_DELETE_IN_PROGRESS',
    'download deletion is already in progress',
  );
}

function restoreDownloadToCompleted(
  database: DatabaseConnection,
  downloadId: number,
): void {
  try {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = database
        .prepare(
          `UPDATE downloads
           SET status = 'completed'
           WHERE id = ? AND status = 'deleting'`,
        )
        .run(downloadId);
      if (result.changes !== 1) {
        throw new Error('download is not deleting');
      }
      database.exec('COMMIT');
    } catch (error) {
      try {
        database.exec('ROLLBACK');
      } catch {
        // The transaction may not have started.
      }
      throw error;
    }
  } catch {
    throw persistenceError();
  }
}

function hardDeleteDeletingRow(
  database: DatabaseConnection,
  downloadId: number,
): void {
  try {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = database
        .prepare("DELETE FROM downloads WHERE id = ? AND status = 'deleting'")
        .run(downloadId);
      if (result.changes !== 1) {
        throw new Error('download is not deleting');
      }
      database.exec('COMMIT');
    } catch (error) {
      try {
        database.exec('ROLLBACK');
      } catch {
        // The transaction may not have started.
      }
      throw error;
    }
  } catch {
    throw persistenceError();
  }
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}

/** true if path resolves; false only for ENOENT; any other FS error fails closed. */
async function pathExists(path: string): Promise<boolean> {
  try {
    await realpath(path);
    return true;
  } catch (error) {
    if (isEnoent(error)) return false;
    throw new BusinessError(
      'DOWNLOAD_DELETE_FAILED',
      'download file deletion failed',
    );
  }
}

/**
 * Prove the persisted main media path is still a readable non-empty regular file
 * under the download root. Used before restoring `completed` after a failed delete.
 */
async function mainMediaIsIntact(
  downloadRoot: string,
  downloadsMountPath: string,
  outputPath: string,
): Promise<boolean> {
  try {
    const file = await validateDownloadFile(
      downloadRoot,
      downloadsMountPath,
      outputPath,
    );
    const intact = file.size > 0;
    await file.handle.close().catch(() => undefined);
    return intact;
  } catch {
    return false;
  }
}

/**
 * Converge a row already marked `deleting`: remove archive media, then hard-delete
 * the row. On media failure, restore to `completed` only when the main media at
 * the persisted output_path is still a non-empty regular file; otherwise keep
 * `deleting` for startup recovery. SQLite transactions stay fully synchronous.
 */
async function finalizeDeletingDownload(
  database: DatabaseConnection,
  downloadsMountPath: string,
  row: DeletingDownloadRow,
  musicMountPath?: string,
): Promise<void> {
  if (row.status !== 'deleting' || row.output_path === null) {
    throw persistenceError();
  }

  if (row.archive_layout === 'monthly_music') {
    const root = await musicRoot(downloadsMountPath, musicMountPath);
    try {
      await checkMusicFile(root, row);
      await unlink(row.output_path);
    } catch (error) {
      if (!isEnoent(error)) {
        restoreDownloadToCompleted(database, row.id);
        throw new BusinessError('DOWNLOAD_DELETE_FAILED', 'music file changed or inaccessible');
      }
    }
    hardDeleteDeletingRow(database, row.id);
    return;
  }
  const configuredRoot = downloadsMountPath;
  const realDownloadRoot = await validateDownloadRoot(
    configuredRoot,
    downloadsMountPath,
  );
  const quarantinePath = deleteQuarantinePath(realDownloadRoot, row.id);
  let originalArchivePath: string;

  if (row.archive_layout === 'download_directory') {
    originalArchivePath = join(realDownloadRoot, row.target_subdirectory ?? '', String(row.id));
  } else if (row.archive_layout === 'legacy_file') {
    originalArchivePath = row.output_path;
  } else {
    throw persistenceError();
  }

  const originalExists = await pathExists(originalArchivePath);
  const quarantineExists = await pathExists(quarantinePath);

  if (!originalExists && !quarantineExists) {
    // Files already removed; only the persistent deleting marker remains.
    hardDeleteDeletingRow(database, row.id);
    return;
  }

  const quarantineParent = join(realDownloadRoot, DELETE_QUARANTINE_DIRECTORY);
  try {
    if (originalExists && !quarantineExists) {
      await mkdir(quarantineParent, { recursive: true });
      await rename(originalArchivePath, quarantinePath);
    }
    await rm(quarantinePath, { recursive: true, force: true });
    // Only remove the shared parent when empty; other deletes may use it concurrently.
    await rmdir(quarantineParent).catch(() => undefined);
  } catch {
    if (await pathExists(quarantinePath) && !(await pathExists(originalArchivePath))) {
      try {
        await rename(quarantinePath, originalArchivePath);
      } catch {
        // Leave status as deleting so startup can retry cleanup.
        throw new BusinessError(
          'DOWNLOAD_DELETE_FAILED',
          'download file deletion failed',
        );
      }
    }
    await rmdir(quarantineParent).catch(() => undefined);

    // Recursive rm is not atomic: restore completed only when main media still
    // exists at the persisted output_path as a non-empty regular file.
    if (
      await mainMediaIsIntact(configuredRoot, downloadsMountPath, row.output_path)
    ) {
      restoreDownloadToCompleted(database, row.id);
    }
    throw new BusinessError('DOWNLOAD_DELETE_FAILED', 'download file deletion failed');
  }

  hardDeleteDeletingRow(database, row.id);
}

export async function recoverDeletingDownloads(
  database: DatabaseConnection,
  downloadsMountPath: string,
  musicMountPath?: string,
): Promise<void> {
  const rows = database
    .prepare(
      `SELECT id, status, output_path, archive_layout, target_subdirectory, music_file_id
       FROM downloads
       WHERE status = 'deleting'
       ORDER BY id`,
    )
    .all() as DeletingDownloadRow[];
  for (const row of rows) {
    await finalizeDeletingDownload(database, downloadsMountPath, row, musicMountPath);
  }
}

export async function deleteDownload(
  database: DatabaseConnection,
  downloadsMountPath: string,
  downloadId: number,
  musicMountPath?: string,
): Promise<void> {
  validateDownloadId(downloadId);
  let row: DeletingDownloadRow | undefined;
  try {
    row = database
      .prepare(
        'SELECT id, status, output_path, archive_layout, target_subdirectory, music_file_id FROM downloads WHERE id = ?',
      )
      .get(downloadId) as DeletingDownloadRow | undefined;
  } catch {
    throw persistenceError();
  }
  if (row === undefined) {
    throw new BusinessError('DOWNLOAD_NOT_FOUND', 'download not found');
  }

  if (row.status === 'deleting') {
    // Only the request that won completed -> deleting may touch files.
    // Startup recovery remains the sole non-HTTP owner of leftover deleting rows.
    throw deleteInProgressError();
  }

  if (!['completed', 'failed', 'canceled', 'interrupted'].includes(row.status)) {
    throw new BusinessError('VALIDATION_ERROR', 'download is not deletable');
  }

  if (row.status !== 'completed') {
    try {
      const result = database.prepare('DELETE FROM downloads WHERE id = ?').run(downloadId);
      if (result.changes !== 1) throw new Error('download is missing');
      return;
    } catch {
      throw persistenceError();
    }
  }
  if (row.output_path === null) throw persistenceError();

  // Prove the archive is still reachable before entering the durable deleting state.
  const downloadRoot = downloadsMountPath;
  const file = await getDownloadFile(database, downloadsMountPath, downloadId, musicMountPath);
  if (row.archive_layout === 'download_directory') {
    const expectedDirectory = join(
      await validateDownloadRoot(downloadRoot, downloadsMountPath),
      row.target_subdirectory ?? '',
      String(downloadId),
    );
    const actualDirectory = await realpath(dirname(file.path)).catch(() => undefined);
    await file.handle.close().catch(() => undefined);
    if (actualDirectory !== expectedDirectory) {
      throw new BusinessError('DOWNLOAD_DELETE_FAILED', 'download directory is invalid');
    }
  } else if (row.archive_layout === 'legacy_file' || row.archive_layout === 'monthly_music') {
    await file.handle.close().catch(() => undefined);
  } else {
    await file.handle.close().catch(() => undefined);
    throw persistenceError();
  }

  if (!tryMarkDownloadDeleting(database, downloadId)) {
    // Another request claimed the transition or the row left completed concurrently.
    const current = database
      .prepare('SELECT status FROM downloads WHERE id = ?')
      .pluck()
      .get(downloadId) as string | undefined;
    if (current === 'deleting') throw deleteInProgressError();
    if (current === undefined) {
      throw new BusinessError('DOWNLOAD_NOT_FOUND', 'download not found');
    }
    throw new BusinessError('VALIDATION_ERROR', 'download is not deletable');
  }

  await finalizeDeletingDownload(database, downloadsMountPath, { ...row, status: 'deleting' }, musicMountPath);
}

export async function retryDownload(
  database: DatabaseConnection,
  downloadsMountPath: string,
  downloadId: number,
  queue: DownloadQueue,
  now = new Date(),
  cookieAuthorizationService?: CookieAuthorizationService,
  musicMountPath?: string,
): Promise<void> {
  validateDownloadId(downloadId);
  if (!Number.isFinite(now.getTime())) {
    throw new BusinessError('VALIDATION_ERROR', 'retry time is invalid');
  }
  try {
    const row = database
      .prepare(
        `SELECT d.id, d.source_type, d.source_url, d.platform,
                c.authorization_platform,
                d.platform_video_id, d.advanced_options_json, d.proxy_url_snapshot,
                d.target_subdirectory, d.archive_layout
         FROM downloads d
         LEFT JOIN channels c ON c.id = d.channel_id
         WHERE d.id = ? AND d.status IN ('failed', 'canceled', 'interrupted')`,
      )
      .get(downloadId) as RetryDownloadRow | undefined;
    if (row === undefined) {
      const exists = database
        .prepare('SELECT id FROM downloads WHERE id = ?')
        .pluck()
        .get(downloadId);
      if (exists === undefined) {
        throw new BusinessError('DOWNLOAD_NOT_FOUND', 'download not found');
      }
      throw new BusinessError('VALIDATION_ERROR', 'download is not retryable');
    }
    const monthly = row.archive_layout === 'monthly_music';
    const downloadRoot = monthly
      ? await musicRoot(downloadsMountPath, musicMountPath)
      : await validateDownloadRoot(downloadsMountPath, downloadsMountPath);
    const weixinCookieFilePath = row.platform === 'weixin'
      ? await findWeixinCookieFilePath(cookieAuthorizationService)
      : undefined;
    const cookieFilePath = row.platform === 'weixin'
      ? undefined
      : await findRetryCookieFilePath(row, cookieAuthorizationService);
    const options = parseStoredOptions(row.advanced_options_json);
    const music = row.platform.startsWith('music:') ? parseMusicJob(row.platform, options) : undefined;
    if (music) assertNoExistingDownload(database, row.platform, row.platform_video_id);
    const filename = monthly && music ? musicFilename(music) : undefined;
    const updated = database
      .prepare(
        `UPDATE downloads
         SET status = 'pending', output_path = NULL, thumbnail_path = NULL,
             output_size_bytes = NULL,
             archive_layout = CASE WHEN archive_layout = 'monthly_music' THEN archive_layout ELSE 'download_directory' END,
             failure_reason = NULL,
             progress_percent = NULL, speed_text = NULL, eta_seconds = NULL,
             exit_code = NULL, started_at = NULL, finished_at = NULL,
             created_at = CASE WHEN archive_layout = 'monthly_music' THEN created_at ELSE ? END
         WHERE id = ?`,
      )
      .run(now.toISOString(), downloadId);
    if (updated.changes !== 1) {
      throw new Error('download is missing');
    }
    const retryJob: QueuedDownload = {
      downloadId,
      sourceUrl: row.source_url,
      platformVideoId: row.platform_video_id,
      downloadRoot,
      downloadsMountPath: monthly ? downloadRoot : downloadsMountPath,
      ...(row.proxy_url_snapshot === null
        ? {}
        : { proxyUrl: row.proxy_url_snapshot }),
      ...(cookieFilePath === undefined ? {} : { cookieFilePath }),
      ...(weixinCookieFilePath === undefined
        ? {}
        : { weixinCookieFilePath }),
      ...(row.target_subdirectory === null
        ? {}
        : { targetSubdirectory: row.target_subdirectory }),
    };
    if (music) queue.enqueue({ ...retryJob, music, ...(filename ? { musicFilename: filename } : {}) });
    else if (options === undefined) queue.enqueue(retryJob);
    else queue.enqueue({ ...retryJob, advancedOptions: options as DownloadAdvancedOptions });
  } catch (error) {
    if (error instanceof BusinessError) throw error;
    throw persistenceError();
  }
}

export interface MoveDownloadInput {
  readonly targetSubdirectory: string | null;
}

function isEExist(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'EEXIST'
  );
}

// ponytail: no cross-process lock. A concurrent delete or move of the same download directory from another process can race the rename; the manager serialises download operations in-process, so this is safe only while every owner is this process. Add a cross-process lock if external mutators land.
export async function moveDownload(
  database: DatabaseConnection,
  downloadsMountPath: string,
  downloadId: number,
  input: MoveDownloadInput,
): Promise<void> {
  validateDownloadId(downloadId);
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid move download input');
  }
  const raw = input as unknown as Record<string, unknown>;
  if (raw.targetSubdirectory !== null && typeof raw.targetSubdirectory !== 'string') {
    throw new BusinessError('VALIDATION_ERROR', 'invalid move download input');
  }
  const targetSubdirectory =
    raw.targetSubdirectory === null ? null : validateTargetSubdirectory(raw.targetSubdirectory);

  let row:
    | {
        status: string;
        archive_layout: string;
        output_path: string | null;
        thumbnail_path: string | null;
        target_subdirectory: string | null;
      }
    | undefined;
  try {
    row = database
      .prepare(
        'SELECT status, archive_layout, output_path, thumbnail_path, target_subdirectory FROM downloads WHERE id = ?',
      )
      .get(downloadId) as typeof row;
  } catch {
    throw persistenceError();
  }
  if (row === undefined) {
    throw new BusinessError('DOWNLOAD_NOT_FOUND', 'download not found');
  }
  if (
    row.status !== 'completed' ||
    row.archive_layout !== 'download_directory' ||
    row.output_path === null
  ) {
    throw new BusinessError('VALIDATION_ERROR', 'download cannot be moved');
  }
  if (targetSubdirectory === row.target_subdirectory) {
    throw new BusinessError('VALIDATION_ERROR', 'download cannot be moved to its current folder');
  }

  const realDownloadRoot = await validateDownloadRoot(downloadsMountPath, downloadsMountPath);
  const currentArchiveDir = join(realDownloadRoot, row.target_subdirectory ?? '', String(downloadId));
  const newArchiveDir =
    targetSubdirectory === null
      ? join(realDownloadRoot, String(downloadId))
      : join(realDownloadRoot, targetSubdirectory, String(downloadId));
  const realCurrentDir = await realpath(dirname(row.output_path)).catch(() => undefined);
  if (realCurrentDir !== currentArchiveDir) {
    throw new BusinessError('VALIDATION_ERROR', 'download archive directory is not as expected');
  }

  if (targetSubdirectory !== null) {
    await mkdir(join(realDownloadRoot, targetSubdirectory), { recursive: true });
  }
  try {
    await lstat(newArchiveDir);
    throw new BusinessError('DOWNLOAD_MOVE_TARGET_EXISTS', 'move target already exists');
  } catch (error) {
    if (error instanceof BusinessError) throw error;
    if (!isEnoent(error)) throw new BusinessError('DOWNLOAD_MOVE_FAILED', 'download move failed');
  }

  try {
    await rename(currentArchiveDir, newArchiveDir);
  } catch (error) {
    if (isEExist(error)) {
      throw new BusinessError('DOWNLOAD_MOVE_TARGET_EXISTS', 'move target already exists');
    }
    throw new BusinessError('DOWNLOAD_MOVE_FAILED', 'download move failed');
  }

  const newOutputPath = join(newArchiveDir, basename(row.output_path));
  const newThumbnailPath =
    row.thumbnail_path === null ? null : join(newArchiveDir, basename(row.thumbnail_path));
  try {
    const updated = database
      .prepare(
        "UPDATE downloads SET output_path = ?, thumbnail_path = ?, target_subdirectory = ? WHERE id = ? AND status = 'completed'",
      )
      .run(newOutputPath, newThumbnailPath, targetSubdirectory, downloadId);
    if (updated.changes !== 1) {
      await rename(newArchiveDir, currentArchiveDir).catch(() => undefined);
      throw new BusinessError('DOWNLOAD_MOVE_FAILED', 'download move failed');
    }
  } catch (error) {
    if (error instanceof BusinessError) throw error;
    throw persistenceError();
  }
}

export function listDownloadFolders(database: DatabaseConnection): string[] {
  const rows = database
    .prepare(
      `SELECT target_subdirectory FROM downloads
       WHERE target_subdirectory IS NOT NULL AND archive_layout <> 'monthly_music'
       GROUP BY target_subdirectory
       ORDER BY MAX(id) DESC
       LIMIT 20`,
    )
    .all() as { target_subdirectory: string }[];
  return rows.map((row) => row.target_subdirectory);
}
