import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import ffmpeg from 'ffmpeg-static';
import { createMediaService, runFfmpeg, validateRenderInput } from './media.js';

const assetId = randomUUID();
const requestBody = (imageId = assetId, ratio = '9:16') => ({
  title: 'Test render', ratio, shots: [{ id: 1, imageId, duration: 1 }],
});

async function fixture(context, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'frameforge-media-'));
  const service = createMediaService({ storePath: path.join(directory, 'media'), ...options });
  await service.ready;
  context.after(async () => {
    await service.awaitIdle();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, service };
}

async function image(directory, color = 'red', extension = 'png') {
  const filename = path.join(directory, `${color}.${extension}`);
  await runFfmpeg(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i',
    `color=c=${color}:s=96x64:r=24`, '-frames:v', '1', '-threads', '1', filename]);
  return readFile(filename);
}

async function httpFixture(context, service) {
  const app = express();
  app.use(service.router);
  app.use(express.json({ limit: '32kb' }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const base = `http://127.0.0.1:${server.address().port}`;
  return (url, options) => fetch(`${base}${url}`, options);
}

test('render validation rejects malformed input and keeps a normalized immutable snapshot', () => {
  const input = requestBody();
  const result = validateRenderInput(input);
  input.shots[0].duration = 50;
  assert.equal(result.shots[0].duration, 1);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.shots[0]));
  const invalid = [null, {}, { ...requestBody(), title: '' }, { ...requestBody(), title: 'a'.repeat(201) },
    { ...requestBody(), ratio: '4:3' }, { ...requestBody(), ratio: {} }, { ...requestBody(), shots: [] },
    { ...requestBody(), shots: Array.from({ length: 21 }, (_, index) => ({ id: index, imageId: assetId, duration: 1 })) },
    { ...requestBody(), shots: [{ id: 1, imageId: '../secret', duration: 1 }] },
    { ...requestBody(), shots: [{ id: 1, imageId: assetId, duration: '1' }] },
    { ...requestBody(), shots: [{ id: 1, imageId: assetId, duration: 0 }] },
    { ...requestBody(), shots: [{ id: 1, imageId: assetId, duration: 61 }] },
    { ...requestBody(), shots: [{ id: 1, imageId: assetId, duration: NaN }] },
    { ...requestBody(), shots: [{ id: 1, imageId: assetId, duration: 1, title: {} }] },
    { ...requestBody(), shots: [requestBody().shots[0], requestBody().shots[0]] },
    { ...requestBody(), shots: Array.from({ length: 4 }, (_, index) => ({ id: index, imageId: assetId, duration: 60 })) }];
  for (const body of invalid) assert.throws(() => validateRenderInput(body), (error) => error.status === 400);
  for (const ratio of ['9:16', '16:9', '1:1']) assert.equal(validateRenderInput(requestBody(assetId, ratio)).ratio, ratio);
  assert.deepEqual(validateRenderInput(requestBody()).shots[0], { id: 1, imageId: assetId, duration: 1 });
  const videoShot = validateRenderInput({ ...requestBody(), shots: [{ id: 1, videoId: assetId, duration: 2, title: 'Generated clip' }] }).shots[0];
  assert.deepEqual(videoShot, { id: 1, videoId: assetId, duration: 2, title: 'Generated clip' });
  assert.throws(() => validateRenderInput({ ...requestBody(), shots: [{ id: 1, videoId: '../bad', imageId: assetId, duration: 1 }] }),
    (error) => error.status === 400);
});

test('FFmpeg unavailable is a safe health result and uploads/renders return 503', async (context) => {
  const { service } = await fixture(context, { ffmpegPath: path.join(os.tmpdir(), randomUUID(), 'missing-ffmpeg') });
  assert.equal((await service.health()).available, false);
  await assert.rejects(service.submit(requestBody()), (error) => error.status === 503);
  const request = await httpFixture(context, service);
  assert.equal((await (await request('/api/media/health')).json()).available, false);
});

test('process runner bounds stderr, times out and reports safe spawn/exit failures', async () => {
  const result = await runFfmpeg(process.execPath, ['-e', 'process.stderr.write("x".repeat(100000))'], { stderrLimit: 512 });
  assert.equal(result.stderr.length, 512);
  await assert.rejects(runFfmpeg(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 100 }), /timed out/);
  await assert.rejects(runFfmpeg(process.execPath, ['-e', 'process.stderr.write("private details");process.exit(1)']), (error) => {
    assert.doesNotMatch(error.message, /private details/);
    return /operation failed/.test(error.message);
  });
});

test('upload HTTP rejects invalid bytes, mismatched type, oversized body, dimensions and unsafe IDs', async (context) => {
  const { directory, service } = await fixture(context);
  const request = await httpFixture(context, service);
  const bytes = await image(directory);
  assert.equal((await request('/api/media/images', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: 'invalid' })).status, 400);
  assert.equal((await request('/api/media/images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
  assert.equal((await request('/api/media/images', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: bytes })).status, 400);
  assert.equal((await request('/api/media/images', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: bytes.subarray(0, 40) })).status, 400);
  assert.equal((await request('/api/media/images', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: Buffer.alloc(0) })).status, 400);
  assert.equal((await request('/api/media/images', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: Buffer.alloc(10 * 1024 * 1024 + 1) })).status, 413);
  const oversized = Buffer.from(bytes);
  oversized.writeUInt32BE(100000, 16);
  await assert.rejects(service.upload(oversized, 'image/png'), (error) => error.status === 413);
  for (const id of ['not-a-uuid', '..%2fsecret', '%2e%2e%5csecret', '%zz']) {
    assert.equal((await request(`/api/media/images/${id}`)).status, 400);
    assert.equal((await request(`/api/renders/${id}`)).status, 400);
  }
  assert.equal((await request(`/api/media/images/${randomUUID()}`)).status, 404);
  assert.equal((await request(`/api/renders/${randomUUID()}`)).status, 404);
  assert.equal((await request('/api/renders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  assert.equal((await request('/api/renders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requestBody()) })).status, 404);
  assert.deepEqual(await readdir(path.join(directory, 'media', 'temp')), []);
});

test('PNG, JPEG and WebP uploads fully decode and normalize to stored PNGs', async (context) => {
  const { directory, service } = await fixture(context);
  for (const [extension, type] of [['png', 'image/png'], ['jpg', 'image/jpeg'], ['webp', 'image/webp']]) {
    const uploaded = await service.upload(await image(directory, 'red', extension), type);
    assert.equal(uploaded.width, 96);
    assert.equal(uploaded.height, 64);
    const stored = await readFile(await service.existingImage(uploaded.id));
    assert.equal(stored.toString('ascii', 1, 4), 'PNG');
    const original = await image(directory, 'red', extension);
    await assert.rejects(service.upload(original.subarray(0, original.length - 2), type), (error) => error.status === 400);
  }
  const large = path.join(directory, 'large.png');
  await runFfmpeg(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=2400x1200', '-frames:v', '1', '-threads', '1', large]);
  const uploaded = await service.upload(await readFile(large), 'image/png');
  assert.equal(uploaded.width, 1920);
  assert.equal(uploaded.height, 960);
});

test('real HTTP upload and two-shot FFmpeg composition produce persistent H264 MP4 with ranges and download', async (context) => {
  const { directory, service } = await fixture(context);
  const request = await httpFixture(context, service);
  const ids = [];
  for (const color of ['red', 'blue']) {
    const response = await request('/api/media/images', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: await image(directory, color) });
    assert.equal(response.status, 201);
    const uploaded = await response.json();
    ids.push(uploaded.id);
    const stored = await request(uploaded.url);
    assert.equal(stored.status, 200);
    assert.match(stored.headers.get('content-type'), /image\/png/);
  }
  const body = { title: 'Distinct images', ratio: '9:16', shots: ids.map((imageId, index) => ({ id: index + 1, imageId, duration: 1 })) };
  const response = await request('/api/renders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(response.status, 202);
  const accepted = await response.json();
  assert.equal(accepted.status, 'queued');
  assert.equal(accepted.progress, 0);
  await service.awaitIdle();
  const job = await (await request(`/api/renders/${accepted.id}`)).json();
  assert.equal(job.status, 'completed', job.error);
  assert.equal(job.progress, 100);
  assert.equal(job.input.shots.length, 2);
  const filename = path.join(directory, 'media', 'jobs', `${job.id}.mp4`);
  const { stderr } = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', filename, '-f', 'null', '-']);
  assert.match(stderr, /Video: h264/);
  assert.match(stderr, /yuv420p/);
  assert.match(stderr, /720x1280/);
  assert.match(stderr, /24 fps/);
  assert.match(stderr, /Duration: 00:00:02\.00/);
  assert.doesNotMatch(stderr, /Audio:/);
  const hashes = await runFfmpeg(ffmpeg, ['-hide_banner', '-loglevel', 'info', '-i', filename, '-vf', 'select=eq(n\\,0)+eq(n\\,24),showinfo', '-frames:v', '2', '-f', 'null', '-']);
  const checksums = [...hashes.stderr.matchAll(/checksum:([0-9A-F]+)/g)].map((match) => match[1]);
  assert.equal(checksums.length, 2);
  assert.notEqual(checksums[0], checksums[1]);
  const padding = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', filename, '-vf',
    'crop=16:16:0:0,signalstats,metadata=print:key=lavfi.signalstats.YAVG', '-frames:v', '1', '-f', 'null', '-']);
  assert.match(padding.stderr, /lavfi.signalstats.YAVG=16(?:\r?\n)/);
  const center = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', filename, '-vf',
    'crop=16:16:(iw-16)/2:(ih-16)/2,signalstats,metadata=print:key=lavfi.signalstats.YAVG', '-frames:v', '1', '-f', 'null', '-']);
  assert.match(center.stderr, /lavfi.signalstats.YAVG=81(?:\r?\n)/);
  const range = await request(job.url, { headers: { Range: 'bytes=0-127' } });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 128);
  assert.match(range.headers.get('content-range'), /bytes 0-127\//);
  const download = await request(job.downloadUrl);
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /attachment; filename="frameforge-[a-f0-9-]+\.mp4"/);
  const output = await readFile(filename);
  assert.ok(output.indexOf(Buffer.from('moov')) < output.indexOf(Buffer.from('mdat')));
  assert.deepEqual(await readdir(path.join(directory, 'media', 'temp')), []);
  const restored = createMediaService({ storePath: path.join(directory, 'media') });
  assert.deepEqual(await restored.getJob(job.id), job);
});

test('mixed still and short generated video render as repeated silent H264 segments', async (context) => {
  const { directory, service } = await fixture(context);
  const still = await service.upload(await image(directory, 'red'), 'image/png');
  const videoId = randomUUID();
  const videoFilename = path.join(directory, 'short-generated.mp4');
  await runFfmpeg(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i',
    'color=c=blue:s=96x64:r=24:d=0.5', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', videoFilename]);
  await writeFile(path.join(directory, 'media', 'videos', `${videoId}.mp4`), await readFile(videoFilename));

  const job = await service.submit({ title: 'Mixed sources', ratio: '9:16', shots: [
    { id: 1, imageId: still.id, duration: 1 },
    { id: 2, videoId, duration: 1 },
  ] });
  await service.awaitIdle();
  const completed = await service.getJob(job.id);
  assert.equal(completed.status, 'completed', completed.error);
  assert.deepEqual(completed.input.shots[1], { id: 2, videoId, duration: 1 });

  const output = path.join(directory, 'media', 'jobs', `${job.id}.mp4`);
  const { stderr } = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', output, '-f', 'null', '-']);
  assert.match(stderr, /Video: h264/);
  assert.match(stderr, /720x1280/);
  assert.match(stderr, /Duration: 00:00:02\.00/);
  assert.doesNotMatch(stderr, /Audio:/);
  const sampled = await runFfmpeg(ffmpeg, ['-hide_banner', '-loglevel', 'info', '-i', output, '-vf',
    'select=eq(n\\,0)+eq(n\\,24)+eq(n\\,36),showinfo', '-frames:v', '3', '-f', 'null', '-']);
  const checksums = [...sampled.stderr.matchAll(/checksum:([0-9A-F]+)/g)].map((match) => match[1]);
  assert.equal(checksums.length, 3);
  assert.notEqual(checksums[0], checksums[1]);
  assert.equal(checksums[1], checksums[2]);
});

test('video source must exist before a render is queued', async (context) => {
  const { service } = await fixture(context);
  await assert.rejects(service.existingVideo(assetId), (error) => error.status === 404);
  await assert.rejects(service.submit({ title: 'Missing source', ratio: '9:16',
    shots: [{ id: 1, videoId: assetId, duration: 1 }] }), (error) => error.status === 404);
});

test('restart fails orphaned queued and running jobs while retaining immutable input', async (context) => {
  const { directory } = await fixture(context);
  const ids = [];
  for (const status of ['queued', 'running']) {
    const id = randomUUID();
    ids.push(id);
    await writeFile(path.join(directory, 'media', 'jobs', `${id}.json`), JSON.stringify({
      id, status, progress: 30, title: 'Interrupted', createdAt: new Date().toISOString(), input: requestBody(),
    }));
  }
  const restored = createMediaService({ storePath: path.join(directory, 'media') });
  for (const id of ids) {
    const job = await restored.getJob(id);
    assert.equal(job.status, 'failed');
    assert.match(job.error, /restarted/);
    assert.deepEqual(job.input, requestBody());
    assert.equal(JSON.parse(await readFile(path.join(directory, 'media', 'jobs', `${id}.json`), 'utf8')).status, 'failed');
  }
});

test('worker failure is persisted, clears temp files and a new submission recovers', async (context) => {
  let fail = true;
  const { directory, service } = await fixture(context, {
    execute: (binary, args, options) => {
      if (fail && args.includes('libx264')) return Promise.reject(new Error('secret internal path'));
      return runFfmpeg(binary, args, options);
    },
  });
  const uploaded = await service.upload(await image(directory), 'image/png');
  const first = await service.submit(requestBody(uploaded.id, '1:1'));
  await service.awaitIdle();
  const failed = await service.getJob(first.id);
  assert.equal(failed.status, 'failed');
  assert.doesNotMatch(failed.error, /secret/);
  assert.equal(JSON.parse(await readFile(path.join(directory, 'media', 'jobs', `${first.id}.json`), 'utf8')).status, 'failed');
  assert.deepEqual(await readdir(path.join(directory, 'media', 'temp')), []);
  fail = false;
  const second = await service.submit(requestBody(uploaded.id, '1:1'));
  await service.awaitIdle();
  assert.equal((await service.getJob(second.id)).status, 'completed');
  const { stderr } = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', path.join(directory, 'media', 'jobs', `${second.id}.mp4`), '-f', 'null', '-']);
  assert.match(stderr, /720x720/);
});

test('queue serializes jobs and bounds backlog including concurrent submissions', async (context) => {
  let release;
  let started;
  const gate = new Promise((resolve) => { release = resolve; });
  const active = new Promise((resolve) => { started = resolve; });
  let activeProcesses = 0;
  let maximum = 0;
  const { directory, service } = await fixture(context, { maxBacklog: 1,
    execute: async (binary, args, options) => {
      if (args.includes('libx264')) {
        activeProcesses++;
        maximum = Math.max(maximum, activeProcesses);
        started();
        await gate;
        try { return await runFfmpeg(binary, args, options); } finally { activeProcesses--; }
      }
      return runFfmpeg(binary, args, options);
    },
  });
  const uploaded = await service.upload(await image(directory), 'image/png');
  await service.submit(requestBody(uploaded.id, '16:9'));
  await active;
  let results;
  try {
    results = await Promise.allSettled([service.submit(requestBody(uploaded.id, '16:9')), service.submit(requestBody(uploaded.id, '16:9'))]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.find((result) => result.status === 'rejected').reason.status, 503);
  } finally {
    release();
  }
  await service.awaitIdle();
  assert.equal(maximum, 1);
  const queued = results.find((result) => result.status === 'fulfilled').value;
  assert.equal((await service.getJob(queued.id)).status, 'completed');
  const { stderr } = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', path.join(directory, 'media', 'jobs', `${queued.id}.mp4`), '-f', 'null', '-']);
  assert.match(stderr, /1280x720/);
});