import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import ffmpeg from 'ffmpeg-static';
import { createMediaService, runFfmpeg } from './media.js';
import { createVideoService } from './videos.js';

const env = { NODE_ENV: 'test', VIDEO_PROVIDER: 'openai', VIDEO_API_KEY: 'mock-key', VIDEO_BASE_URL: 'https://video.example/v1', VIDEO_MODEL: 'mock-video', VIDEO_DURATIONS: '4,8,12' };
const requestBody = (requestId = randomUUID(), patch = {}) => ({ requestId, confirmed: true, shotId: 1,
  title: 'A quiet morning', prompt: 'A small boat crossing a still lake at dawn.', negativePrompt: 'No text or logos.', duration: 4, ratio: '9:16', ...patch });
let fixtureDir;
let mp4;

test.before(async () => {
  fixtureDir = await mkdtemp(path.join(os.tmpdir(), 'frameforge-video-fixture-'));
  const fixturePath = path.join(fixtureDir, 'fixture.mp4');
  await runFfmpeg(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i',
    'color=c=teal:s=96x64:r=24:d=1', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', fixturePath]);
  mp4 = await readFile(fixturePath);
});

test.after(async () => rm(fixtureDir, { recursive: true, force: true }));

async function setup(context, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'frameforge-video-'));
  const service = createVideoService({ storePath: path.join(directory, 'media'), env, ...options });
  await service.ready;
  context.after(async () => {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, service };
}

function completedMock({ body = mp4, provider = 'openai', host = 'https://video.example' } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    calls.push({ url: parsed.href, options });
    if (options.method === 'POST') return Response.json({ id: 'provider-task-1', status: 'completed' });
    if (provider === 'openai') return new Response(body, { headers: { 'Content-Type': 'video/mp4' } });
    return new Response(null, { status: 500 });
  };
  return { calls, fetchImpl };
}

async function waitFor(service, id, status = 'completed') {
  for (let attempt = 0; attempt < 100; attempt++) {
    const job = await service.getJob(id);
    if (job.status === status || job.status === 'failed') return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Generation did not settle');
}

async function httpFor(context, service) {
  const app = express();
  app.use(service.router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  return (url, options) => fetch(`${base}${url}`, options);
}

test('health reveals only safe provider presence and strict input validation rejects invalid fields', async () => {
  const missing = createVideoService({ env: { NODE_ENV: 'test' } });
  await missing.ready;
  assert.deepEqual(await missing.health(), { available: false, provider: 'openai', model: 'sora-2', durations: [4, 8, 12], ratios: ['9:16', '16:9'], error: 'Video provider credentials are not configured' });
  await assert.rejects(missing.submit(requestBody()), (error) => error.status === 503);
  await missing.close();

  const { service } = await setup({ after() {} });
  for (const patch of [{ confirmed: false }, { shotId: 1.5 }, { title: '' }, { title: 'x'.repeat(201) },
    { prompt: '' }, { prompt: 'x'.repeat(2501) }, { negativePrompt: 'x'.repeat(801) }, { duration: 5 }, { ratio: '1:1' }, { extra: true }]) {
    await assert.rejects(service.submit(requestBody(randomUUID(), patch)), (error) => error.status === 400);
  }
  await assert.rejects(service.submit(requestBody('not-a-uuid')), (error) => error.status === 400);
  await service.close();

  for (const options of [
    { env: { ...env, VIDEO_MODEL: ' '.repeat(5) } },
    { env: { ...env, VIDEO_MODEL: 'm'.repeat(201) } },
    { env: { ...env, VIDEO_POLL_INTERVAL_MS: '2147483648' } },
    { env: { ...env, VIDEO_JOB_TIMEOUT_MS: '2147483648' } },
    { requestTimeoutMs: 2147483648 },
  ]) {
    const invalid = createVideoService({ storePath: path.join(os.tmpdir(), randomUUID()), env, ...options });
    await invalid.ready;
    assert.equal((await invalid.health()).available, false);
    await invalid.close();
  }
});

test('HTTP routes expose safe health, accept confirmed requests and return local job snapshots', async (context) => {
  const { service } = await setup(context, completedMock());
  const request = await httpFor(context, service);
  const health = await (await request('/api/video-generations/health')).json();
  assert.equal(health.available, true);
  assert.deepEqual(health.durations, [4, 8, 12]);
  assert.equal(JSON.stringify(health).includes('mock-key'), false);
  const input = requestBody();
  const accepted = await request('/api/video-generations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal(accepted.status, 202);
  const job = await accepted.json();
  assert.equal(job.id, input.requestId);
  const rejected = await request('/api/video-generations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, confirmed: false }) });
  assert.equal(rejected.status, 400);
  await waitFor(service, job.id);
  const snapshot = await (await request(`/api/video-generations/${job.id}`)).json();
  assert.equal(snapshot.status, 'completed');
  assert.equal(snapshot.prompt, input.prompt);
  assert.equal(snapshot.negativePrompt, input.negativePrompt);
  assert.equal('providerId' in snapshot, false);
});

test('OpenAI-style submission is idempotent and successful output is fully decoded, silent MP4 with byte ranges', async (context) => {
  const { directory, service } = await setup(context, completedMock());
  const request = requestBody();
  const accepted = await service.submit(request);
  assert.equal(accepted.id, request.requestId);
  assert.ok(['queued', 'running', 'completed'].includes(accepted.status));
  const replay = await service.submit(request);
  assert.equal(replay.id, accepted.id);
  assert.equal(replay.prompt, accepted.prompt);
  await assert.rejects(service.submit({ ...request, prompt: 'Changed prompt' }), (error) => error.status === 409);
  const complete = await waitFor(service, request.requestId);
  assert.equal(complete.status, 'completed', complete.error);
  assert.equal(complete.url, `/api/video-generations/${request.requestId}/video`);
  assert.equal('providerId' in complete, false);
  const stored = path.join(directory, 'media', 'videos', `${request.requestId}.mp4`);
  const decoded = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', stored, '-f', 'null', '-']);
  assert.match(decoded.stderr, /Video: h264/);
  assert.doesNotMatch(decoded.stderr, /Audio:/);
  const restarted = createMediaService({ storePath: path.join(directory, 'media') });
  assert.equal(await restarted.existingVideo(request.requestId), stored);
  const http = await httpFor(context, service);
  const range = await http(complete.url, { headers: { Range: 'bytes=0-63' } });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 64);
  const download = await http(complete.downloadUrl);
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /frameforge-[a-f0-9-]+\.mp4/);
});

test('only two active jobs are reserved and a chargeable submission is never retried', async (context) => {
  let posts = 0;
  let releasePosts;
  const postsGate = new Promise((resolve) => { releasePosts = resolve; });
  const { service } = await setup(context, { fetchImpl: async (_url, options) => {
    posts++;
    assert.equal(options.method, 'POST');
    await postsGate;
    throw new Error('connection lost after submit');
  } });
  const first = await service.submit(requestBody());
  const second = await service.submit(requestBody());
  await assert.rejects(service.submit(requestBody()), (error) => error.status === 429);
  releasePosts();
  const failed = await waitFor(service, first.id, 'failed');
  await waitFor(service, second.id, 'failed');
  assert.match(failed.error, /uncertain/);
  assert.equal(posts, 2);
});

test('an HTTP 500 during submission remains uncertain and is not automatically retried', async (context) => {
  let posts = 0;
  const { service } = await setup(context, { fetchImpl: async (_url, options = {}) => {
    assert.equal(options.method, 'POST');
    posts++;
    return Response.json({ error: 'provider failure details' }, { status: 500 });
  } });
  const accepted = await service.submit(requestBody());
  const failed = await waitFor(service, accepted.id, 'failed');
  assert.match(failed.error, /uncertain/);
  assert.equal(posts, 1);
  assert.doesNotMatch(JSON.stringify(failed), /provider failure details/);
});

test('polling retries transient and malformed responses without resubmitting', async (context) => {
  let posts = 0;
  let polls = 0;
  const { service } = await setup(context, { pollIntervalMs: 1, fetchImpl: async (url, options = {}) => {
    const parsed = new URL(url);
    if (options.method === 'POST') {
      posts++;
      return Response.json({ id: 'retry-task', status: 'running' });
    }
    if (parsed.pathname.endsWith('/content')) return new Response(mp4);
    polls++;
    if (polls === 1) return new Response('temporarily unavailable', { status: 503 });
    if (polls === 2) return Response.json(null);
    if (polls === 3) return new Response('{not-json');
    return Response.json({ id: 'retry-task', status: 'completed' });
  } });
  const accepted = await service.submit(requestBody());
  const complete = await waitFor(service, accepted.id);
  assert.equal(complete.status, 'completed', complete.error);
  assert.equal(posts, 1);
  assert.equal(polls, 4);
});

test('repeated poll failures become a known timeout at the job deadline', async (context) => {
  let currentTime = 1000000;
  let polls = 0;
  const { service } = await setup(context, { env: { ...env, VIDEO_JOB_TIMEOUT_MS: '60000' }, now: () => currentTime, pollIntervalMs: 1,
    fetchImpl: async (_url, options = {}) => {
      if (options.method === 'POST') return Response.json({ id: 'deadline-task', status: 'running' });
      polls++;
      currentTime += 60001;
      throw new Error('temporary network error');
    } });
  const accepted = await service.submit(requestBody());
  const failed = await waitFor(service, accepted.id, 'failed');
  assert.match(failed.error, /timed out/);
  assert.equal(polls, 1);
});

test('close aborts active requests and preserves the accepted provider job for restart', async (context) => {
  let pollStarted;
  const started = new Promise((resolve) => { pollStarted = resolve; });
  let aborted = false;
  const { service } = await setup(context, { fetchImpl: async (_url, options = {}) => {
    if (options.method === 'POST') return Response.json({ id: 'closing-task', status: 'running' });
    pollStarted();
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => {
      aborted = true;
      reject(new Error('aborted during close'));
    }, { once: true }));
  } });
  const accepted = await service.submit(requestBody());
  await started;
  await service.close();
  assert.equal(aborted, true);
  const preserved = await service.getJob(accepted.id);
  assert.equal(preserved.status, 'running');
});

test('close interrupts a long poll sleep and does not convert a running job to failed', async (context) => {
  let polls = 0;
  const { service } = await setup(context, { pollIntervalMs: 60000, fetchImpl: async (_url, options = {}) => {
    if (options.method === 'POST') return Response.json({ id: 'sleeping-task', status: 'running' });
    polls++;
    return Response.json({ id: 'sleeping-task', status: 'running' });
  } });
  const accepted = await service.submit(requestBody());
  while (!polls) await new Promise((resolve) => setTimeout(resolve, 1));
  await service.close();
  assert.equal(polls, 1);
  assert.equal((await service.getJob(accepted.id)).status, 'running');
});

test('close during output download preserves the running job and removes partial files', async (context) => {
  let downloadStarted;
  const started = new Promise((resolve) => { downloadStarted = resolve; });
  const { directory, service } = await setup(context, { fetchImpl: async (url, options = {}) => {
    const parsed = new URL(url);
    if (options.method === 'POST') return Response.json({ id: 'download-close-task', status: 'running' });
    if (parsed.pathname.endsWith('/content')) {
      downloadStarted();
      const body = new ReadableStream({ start(controller) {
        options.signal.addEventListener('abort', () => controller.error(new Error('download aborted')), { once: true });
      } });
      return new Response(body);
    }
    return Response.json({ id: 'download-close-task', status: 'completed' });
  } });
  const accepted = await service.submit(requestBody());
  await started;
  await service.close();
  assert.equal((await service.getJob(accepted.id)).status, 'running');
  assert.deepEqual(await readdir(path.join(directory, 'media', 'video-temp')), []);
});

test('provider failures, unsupported states and unsafe output URLs fail without leaking provider details', async (context) => {
  const outputs = [
    { response: Response.json({ id: 'x', status: 'failed', error: 'secret provider detail' }) },
    { response: Response.json({ id: 'y', status: 'completed' }), content: new Response(mp4, { status: 302, headers: { Location: 'https://attacker.example/file.mp4' } }) },
  ];
  for (const scenario of outputs) {
    const { service } = await setup(context, { env: { ...env, VIDEO_PROVIDER: 'json-async', VIDEO_BASE_URL: 'https://json.example/v1' }, fetchImpl: async (url, options) => {
      if (options.method === 'POST') return scenario.response;
      return scenario.content || Response.json({ id: 'x', status: 'unknown' });
    } });
    const accepted = await service.submit(requestBody(randomUUID(), { ratio: '1:1' }));
    const final = await waitFor(service, accepted.id, 'failed');
    assert.equal(final.status, 'failed');
    assert.doesNotMatch(JSON.stringify(final), /secret provider detail|attacker\.example/);
  }
});

test('JSON async provider uses its contract, allows configured CDN hosts, and never sends bearer auth to output URLs', async (context) => {
  const cdn = 'https://cdn.example/out.mp4?sig=temporary';
  const seen = [];
  const { service } = await setup(context, { env: { ...env, VIDEO_PROVIDER: 'json-async', VIDEO_BASE_URL: 'https://json.example/v1', VIDEO_OUTPUT_HOSTS: 'cdn.example' },
    fetchImpl: async (url, options = {}) => {
      const parsed = new URL(url);
      seen.push({ url: parsed.href, options });
      if (options.method === 'POST') return Response.json({ id: 'json-task', status: 'completed', video_url: cdn });
      return new Response(mp4);
    } });
  const accepted = await service.submit(requestBody(randomUUID(), { ratio: '1:1' }));
  const complete = await waitFor(service, accepted.id);
  assert.equal(complete.status, 'completed', complete.error);
  const post = seen[0];
  assert.deepEqual(JSON.parse(post.options.body), { model: 'mock-video', prompt: 'A small boat crossing a still lake at dawn.', negative_prompt: 'No text or logos.', duration: 4, aspect_ratio: '1:1' });
  assert.equal(seen[1].url, cdn);
  assert.equal(seen[1].options.headers.Authorization, undefined);
});

test('provider body and video output limits, redirect policy and authorization boundaries are enforced', async (context) => {
  const metadataLimit = createVideoService({ storePath: path.join(os.tmpdir(), randomUUID()), env,
    fetchImpl: async () => new Response(null, { headers: { 'Content-Length': String(1024 * 1024 + 1) } }) });
  await metadataLimit.ready;
  const metadataJob = await metadataLimit.submit(requestBody());
  assert.equal((await waitFor(metadataLimit, metadataJob.id, 'failed')).status, 'failed');
  await metadataLimit.close();

  const videoLimit = createVideoService({ storePath: path.join(os.tmpdir(), randomUUID()), env,
    fetchImpl: async (_url, options) => options.method === 'POST'
      ? Response.json({ id: 'oversized-video', status: 'completed' })
      : new Response(null, { headers: { 'Content-Length': String(100 * 1024 * 1024 + 1) } }) });
  await videoLimit.ready;
  const videoJob = await videoLimit.submit(requestBody());
  assert.equal((await waitFor(videoLimit, videoJob.id, 'failed')).status, 'failed');
  await videoLimit.close();

  const huge = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); controller.close(); } });
  const { service } = await setup(context, { fetchImpl: async (_url, options) => options.method === 'POST'
    ? Response.json({ id: 'oversized', status: 'completed' })
    : new Response(huge) });
  const accepted = await service.submit(requestBody());
  assert.equal((await waitFor(service, accepted.id, 'failed')).status, 'failed');

  const privateService = createVideoService({ storePath: path.join(os.tmpdir(), randomUUID()), env: { ...env, VIDEO_PROVIDER: 'json-async', VIDEO_BASE_URL: 'https://json.example/v1' },
    fetchImpl: async (_url, options) => options.method === 'POST'
      ? Response.json({ id: 'private', status: 'completed', video_url: 'https://127.0.0.1/private.mp4' })
      : new Response(mp4) });
  await privateService.ready;
  const job = await privateService.submit(requestBody(randomUUID(), { ratio: '1:1' }));
  assert.equal((await waitFor(privateService, job.id, 'failed')).status, 'failed');
  await privateService.close();
});

test('concurrent identical requests share one job and restart resumes provider polling without resubmitting', async (context) => {
  let submissions = 0;
  const { directory, service } = await setup(context, { fetchImpl: async (url, options = {}) => {
    const parsed = new URL(url);
    if (options.method === 'POST') {
      submissions++;
      return Response.json({ id: 'provider-task', status: 'running' });
    }
    if (parsed.pathname.endsWith('/content')) return new Response(mp4);
    return Response.json({ id: 'provider-task', status: 'completed' });
  } });
  const duplicate = requestBody();
  const [first, second] = await Promise.all([service.submit(duplicate), service.submit(duplicate)]);
  assert.equal(first.id, second.id);
  assert.equal((await waitFor(service, first.id)).status, 'completed');
  assert.equal(submissions, 1);

  const id = randomUUID();
  const fingerprint = createHash('sha256').update('openai\nmock-video\nhttps://video.example/v1').digest('hex');
  const resumedJob = { id, input: requestBody(id), shotId: 1, title: 'A quiet morning', prompt: 'A small boat crossing a still lake at dawn.',
    negativePrompt: 'No text or logos.', duration: 4, ratio: '9:16', model: 'mock-video', provider: 'openai', fingerprint,
    providerId: 'persisted-task', status: 'running', progress: 40, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    deadlineAt: new Date(Date.now() + 60000).toISOString() };
  await writeFile(path.join(directory, 'media', 'video-jobs', `${id}.json`), JSON.stringify(resumedJob));
  const restored = createVideoService({ storePath: path.join(directory, 'media'), env, fetchImpl: async (url, options = {}) => {
    assert.notEqual(options.method, 'POST');
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/content')) return new Response(mp4);
    assert.equal(parsed.pathname, '/v1/videos/persisted-task');
    return Response.json({ id: 'persisted-task', status: 'completed' });
  } });
  await restored.ready;
  assert.equal((await waitFor(restored, id)).status, 'completed');
  await restored.close();
});

test('restart fails orphaned jobs and refuses polling when provider configuration changes', async (context) => {
  const { directory, service } = await setup(context, { fetchImpl: async () => { throw new Error('not expected'); } });
  const id = randomUUID();
  const base = { id, input: requestBody(id), shotId: 1, title: 'A quiet morning', prompt: 'A small boat crossing a still lake at dawn.',
    negativePrompt: 'No text or logos.', duration: 4, ratio: '9:16', model: 'mock-video', provider: 'openai',
    fingerprint: createHash('sha256').update('openai\nmock-video\nhttps://video.example/v1').digest('hex'),
    status: 'queued', progress: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + 60000).toISOString() };
  await writeFile(path.join(directory, 'media', 'video-jobs', `${id}.json`), JSON.stringify(base));
  const restored = createVideoService({ storePath: path.join(directory, 'media'), env, fetchImpl: async () => { throw new Error('must not resubmit'); } });
  await restored.ready;
  assert.equal((await restored.getJob(id)).status, 'failed');
  assert.match((await restored.getJob(id)).error, /uncertain/);
  await restored.close();
  assert.equal((await service.health()).available, true);

  const changedId = randomUUID();
  await writeFile(path.join(directory, 'media', 'video-jobs', `${changedId}.json`), JSON.stringify({ ...base, id: changedId,
    input: requestBody(changedId), providerId: 'do-not-send-to-new-base', fingerprint: base.fingerprint }));
  let calls = 0;
  const changed = createVideoService({ storePath: path.join(directory, 'media'), env: { ...env, VIDEO_BASE_URL: 'https://other.example/v1' },
    fetchImpl: async () => { calls++; throw new Error('must not call changed provider'); } });
  await changed.ready;
  assert.equal((await changed.getJob(changedId)).status, 'failed');
  assert.equal(calls, 0);
  await changed.close();
});