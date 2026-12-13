import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { downloadMusic, musicResult, parseMusicJob, searchMusic, selectedTrack } from '../../src/music.js';
import { YtDlpTaskCancellationError } from '../../src/yt-dlp-task-cancellation.js';

const run = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({
  execFile: Object.assign(() => {}, { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}));

const song = { lossless: 'unavailable' as const, source: 'kuwo' as const, id: '1', name: '十年', artist: '陈奕迅', album: '黑白灰', duration: 205 };
const other = { ...song, lossless: 'available' as const, source: 'migu' as const, id: '2', duration: 207 };
const combined = { ...song, alternatives: [other] };
let cwd: string;
afterEach(async () => {
  run.mockReset();
  if (cwd) await rm(cwd, { recursive: true, force: true });
});

it('combines matching versions in service order and preserves the signed choices', async () => {
  run.mockResolvedValueOnce({ stdout: JSON.stringify([{ ...song, name: '明年今日' }, song]) })
    .mockResolvedValueOnce({ stdout: JSON.stringify([other]) })
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce({ stdout: '[]' });
  const tracks = await searchMusic({ source: 'all', query: '陈奕迅 十年' });
  expect(tracks).toHaveLength(2);
  expect(tracks).toContainEqual(combined);
  const { selection, alternateSources } = musicResult(combined);
  expect(alternateSources).toEqual(['migu']);
  expect(musicResult(combined).lossless).toBe('available');
  expect(musicResult(song).lossless).toBe('unavailable');
  expect(musicResult({ ...song, alternatives: [{ ...other, lossless: 'unknown' }] }).lossless).toBe('unknown');
  const selected = selectedTrack({ selection });
  expect(selected).not.toHaveProperty('lossless');
  expect(selected.alternatives?.[0]).not.toHaveProperty('lossless');
  expect(selected).toMatchObject({ id: '1', source: 'kuwo', alternatives: [{ id: '2', source: 'migu' }] });
  expect(parseMusicJob('music:kuwo', combined)).toEqual(combined);
});

it.each([{ duration: 208 }, { name: '十年 (Live)' }, { artist: '翻唱' }, { album: '精选' }, { album: '' }])(
  'never switches versions for %j', async (change) => {
    const candidate = { ...other, ...change };
    run.mockResolvedValueOnce({ stdout: JSON.stringify([song]) })
      .mockResolvedValueOnce({ stdout: JSON.stringify([candidate]) })
      .mockResolvedValue({ stdout: '[]' });
    expect(await searchMusic({ source: 'all', query: '十年' })).toEqual([song, candidate]);
    expect(() => parseMusicJob('music:kuwo', { ...song, alternatives: [candidate] })).toThrow();
  },
);

it('distinguishes a failed search from valid empty results and honors a single service', async () => {
  run.mockResolvedValueOnce({ stdout: JSON.stringify([other]) });
  expect(await searchMusic({ source: 'migu', query: '十年' })).toEqual([other]);
  expect(run).toHaveBeenCalledTimes(1);
  run.mockResolvedValue({ stdout: '[]' });
  expect(await searchMusic({ source: 'all', query: '十年' })).toEqual([]);
  run.mockRejectedValue(new Error('unavailable'));
  await expect(searchMusic({ source: 'all', query: '十年' })).rejects.toMatchObject({ code: 'MUSIC_SEARCH_FAILED' });
});

it.each([undefined, 'yes', false])('rejects unknown lossless states %j', async (lossless) => {
  run.mockResolvedValueOnce({ stdout: JSON.stringify([{ ...song, lossless }]) });
  await expect(searchMusic({ source: 'kuwo', query: '十年' })).rejects.toMatchObject({ code: 'MUSIC_SEARCH_FAILED' });
});

const md5 = '1234567890abcdef1234567890abcdef';
function audio(bits = 16, tail = '') {
  const header = Buffer.alloc(42);
  header.write('fLaC');
  header[7] = 34;
  header.writeUInt16BE((bits - 1) << 4, 20);
  header.write(md5, 26, 'hex');
  return Buffer.concat([header, Buffer.alloc(50), Buffer.from(tail, 'hex')]);
}
function ffmpeg(duration: number, checksum = md5) {
  return { stdout: 'out_time_us=' + duration * 1000000, stderr: 'MD5=' + checksum };
}
const signal = new AbortController().signal;
describe('lossless validation', () => {
  it.each([
    [16, 'f000ff0f44444048463c360e55fff0', 0],
    [24, 'f000ff0f4740384048463c36' + '00'.repeat(14) + '0e55fff0', 0],
    [16, 'ff'.repeat(15), 15],
  ] as const)('only trims known trailers (%i bit, %s)', async (bits, tail, remaining) => {
    cwd = await mkdtemp(join(tmpdir(), 'flac-'));
    const path = join(cwd, 'source.flac');
    run.mockImplementationOnce(() => writeFile(path, audio(bits, tail)))
      .mockImplementationOnce(async (_exe, args) => {
        expect(args).toContain('pcm_s' + bits + 'le');
        expect(args).toContain('-xerror');
        expect(args).toContain('copy');
        expect((await readFile(path)).length).toBe(audio().length + remaining);
        return ffmpeg(205);
      });
    expect((await downloadMusic(song, cwd, signal)).song).toEqual(song);
  });

  it('discards a bad checksum before trying the signed alternative and keeps the selected file ID', async () => {
    cwd = await mkdtemp(join(tmpdir(), 'flac-'));
    const source = join(cwd, 'source.flac');
    const output = join(cwd, '1.flac');
    run.mockImplementationOnce(() => writeFile(source, audio()))
      .mockImplementationOnce(async () => {
        await writeFile(output, 'bad');
        return ffmpeg(205, 'wrong');
      })
      .mockImplementationOnce(async (_exe, args) => {
        expect(args[1]).toBe('migu');
        await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
        await writeFile(source, audio(), { flag: 'wx' });
      })
      .mockResolvedValueOnce(ffmpeg(205.5));
    expect(await downloadMusic(combined, cwd, signal)).toEqual({ path: output, song: other });
  });

  it.each([[song, 206.1], [other, 209.1]] as const)('rejects a wrong duration for %j', async (track, duration) => {
    cwd = await mkdtemp(join(tmpdir(), 'flac-'));
    run.mockImplementationOnce(() => writeFile(join(cwd, 'source.flac'), audio()))
      .mockResolvedValueOnce(ffmpeg(duration));
    await expect(downloadMusic(track, cwd, signal)).rejects.toThrow('时长不符');
  });

  it('stops on cancellation, credentials or local failures without revealing helper output', async () => {
    for (const code of [13, 1]) {
      run.mockRejectedValueOnce({ code, message: 'sensitive' });
      await expect(downloadMusic(combined, cwd, signal)).rejects.toThrow(/授权文件|临时目录/);
    }
    run.mockRejectedValueOnce({ code: 11 });
    await expect(downloadMusic(combined, cwd, AbortSignal.abort())).rejects.toBeInstanceOf(YtDlpTaskCancellationError);
    expect(run).toHaveBeenCalledTimes(3);
  });
});
