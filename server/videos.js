import express from 'express';
import ffmpegStatic from 'ffmpeg-static';
import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { access, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from './media.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maxProviderBytes = 1024 * 1024;
const maxVideoBytes = 100 * 1024 * 1024;
const maxTimerMs = 2147483647;
const maxPollBackoffMs = 30000;
const providerStatuses = new Set(['queued', 'in_progress', 'running', 'processing', 'pending', 'completed', 'succeeded', 'failed', 'cancelled']);

class VideoError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function exactKeys(body, allowed) {
  return Object.keys(body).every((key) => allowed.includes(key));
}

function configured(env) {
  const provider = env.VIDEO_PROVIDER || 'openai';
  const configuredModel = env.VIDEO_MODEL;
  const model = typeof configuredModel === 'string' && configuredModel.trim() ? configuredModel.trim() : 'sora-2';
  const baseText = typeof env.VIDEO_BASE_URL === 'string' && env.VIDEO_BASE_URL.trim()
    ? env.VIDEO_BASE_URL.trim()
    : provider === 'openai' ? 'https://api.openai.com/v1' : '';
  const allowHttp = env.VIDEO_ALLOW_HTTP === 'true' && ['development', 'test'].includes(env.NODE_ENV);
  let base;
  let error;
  if (!['openai', 'json-async'].includes(provider)) error = 'Unsupported video provider';
  if (configuredModel !== undefined && (typeof configuredModel !== 'string' || !configuredModel.trim() || model.length > 200)) {
    error ??= 'Video model configuration is invalid';
  }
  try {
    if (!baseText) throw new Error();
    base = new URL(baseText);
    if ((base.protocol !== 'https:' && !(allowHttp && base.protocol === 'http:')) ||
      base.username || base.password || base.search || base.hash) throw new Error();
    base.pathname = base.pathname.replace(/\/+$/, '');
    if (!base.pathname) base.pathname = '/';
  } catch {
    error ??= 'Video provider URL is invalid';
  }
  const durationsText = env.VIDEO_DURATIONS || '4,8,12';
  const durations = durationsText.split(',').map((item) => Number(item.trim()));
  if (!durations.length || durations.some((duration) => !Number.isSafeInteger(duration) || duration < 1 || duration > 60) ||
      new Set(durations).size !== durations.length) error ??= 'Video durations are invalid';
  const pollIntervalMs = Number(env.VIDEO_POLL_INTERVAL_MS || 5000);
  const timeoutMs = Number(env.VIDEO_JOB_TIMEOUT_MS || 1800000);
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1000 || pollIntervalMs > maxTimerMs) error ??= 'Video polling configuration is invalid';
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 60000 || timeoutMs > maxTimerMs) error ??= 'Video timeout configuration is invalid';
  const outputHosts = (env.VIDEO_OUTPUT_HOSTS || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (outputHosts.some((host) => host.includes('/') || host.includes(':') || host.includes('@'))) error ??= 'Video output host configuration is invalid';
  const ratios = provider === 'json-async' ? ['9:16', '16:9', '1:1'] : ['9:16', '16:9'];
  const apiKey = typeof env.VIDEO_API_KEY === 'string' ? env.VIDEO_API_KEY.trim() : '';
  if (!apiKey) error ??= 'Video provider credentials are not configured';
  return { provider, model, base, apiKey, durations: durations.filter(Number.isSafeInteger), ratios,
    pollIntervalMs, timeoutMs, outputHosts: new Set(outputHosts), allowHttp, error };
}

function safeConfig(config) {
  return { available: !config.error, provider: config.provider, model: config.model,
    durations: config.durations, ratios: config.ratios, ...(config.error ? { error: config.error } : {}) };
}

function normalizeInput(body, config) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      !exactKeys(body, ['requestId', 'confirmed', 'shotId', 'title', 'prompt', 'negativePrompt', 'duration', 'ratio'])) {
    throw new VideoError(400, 'Invalid video generation request');
  }
  if (body.confirmed !== true) throw new VideoError(400, 'Explicit confirmation is required');
  if (typeof body.requestId !== 'string' || !uuidPattern.test(body.requestId)) throw new VideoError(400, 'A UUID requestId is required');
  if (!Number.isSafeInteger(body.shotId)) throw new VideoError(400, 'shotId must be a safe integer');
  if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 200) throw new VideoError(400, 'Title must be 1 to 200 characters');
  if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.trim().length > 2500) throw new VideoError(400, 'Prompt must be 1 to 2500 characters');
  const negativePrompt = body.negativePrompt === undefined ? '' : body.negativePrompt;
  if (typeof negativePrompt !== 'string' || negativePrompt.trim().length > 800) throw new VideoError(400, 'Negative prompt must be at most 800 characters');
  if (!config.durations.includes(body.duration)) throw new VideoError(400, 'Unsupported video duration');
  if (!config.ratios.includes(body.ratio)) throw new VideoError(400, 'Unsupported video ratio');
  return Object.freeze({ requestId: body.requestId.toLowerCase(), shotId: body.shotId, title: body.title.trim(),
    prompt: body.prompt.trim(), negativePrompt: negativePrompt.trim(), duration: body.duration, ratio: body.ratio });
}

async function readBounded(response, limit, text = false) {
  const stated = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(stated) && stated > limit) throw new Error('response too large');
  if (!response.body) return text ? '' : Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error('response too large');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, size);
  return text ? bytes.toString('utf8') : bytes;
}

function privateLiteral(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
  if (host.startsWith('::ffff:') && isIP(host.slice(7)) === 4) return privateLiteral(host.slice(7));
  const version = isIP(host);
  if (version === 4) {
    const [a, b] = host.split('.').map(Number);
    return a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 0;
  }
  return version === 6 && (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:'));
}

export function createVideoService({
  env = process.env,
  fetchImpl = fetch,
  storePath = process.env.MEDIA_STORE_PATH || path.join(here, 'data', 'media'),
  execute = runFfmpeg,
  ffmpegPath = process.env.FFMPEG_PATH || ffmpegStatic,
  pollIntervalMs,
  requestTimeoutMs = 30000,
  now = () => Date.now(),
} = {}) {
  const root = path.resolve(storePath);
  const jobsPath = path.join(root, 'video-jobs');
  const videosPath = path.join(root, 'videos');
  const tempPath = path.join(root, 'video-temp');
  const config = configured(env);
  const effectivePollIntervalMs = pollIntervalMs ?? config.pollIntervalMs;
  if (!Number.isSafeInteger(effectivePollIntervalMs) || effectivePollIntervalMs < 1 || effectivePollIntervalMs > maxTimerMs) {
    config.error ??= 'Video polling configuration is invalid';
  }
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > maxTimerMs) {
    config.error ??= 'Video request timeout configuration is invalid';
  }
  const fingerprint = createHash('sha256').update(`${config.provider}\n${config.model}\n${config.base?.origin}${config.base?.pathname}`).digest('hex');
  const jobs = new Map();
  const workers = new Map();
  const sleeps = new Map();
  const controllers = new Set();
  const submissions = new Map();
  let reservations = 0;
  let closed = false;
  let closePromise;

  const filename = (id) => path.join(videosPath, `${id}.mp4`);
  const jobFile = (id) => path.join(jobsPath, `${id}.json`);

  async function persist(job) {
    const target = jobFile(job.id);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(job), { flag: 'wx' });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  function publicJob(job) {
    const { id, shotId, title, prompt, negativePrompt, duration, ratio, model, status, progress, error, url, downloadUrl, createdAt } = job;
    return structuredClone({ id, shotId, title, prompt, negativePrompt, duration, ratio,
      model, status, progress, ...(error ? { error } : {}), ...(url ? { url, downloadUrl } : {}), createdAt });
  }

  function apiUrl(resource) {
    const basePath = config.base.pathname.replace(/\/+$/, '');
    return new URL(`${basePath}${resource}`, config.base.origin);
  }

  async function request(url, init = {}) {
    const controller = new AbortController();
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    timer.unref?.();
    const finish = () => {
      clearTimeout(timer);
      controllers.delete(controller);
    };
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'error' });
      return { response, finish };
    } catch (error) {
      finish();
      throw error;
    }
  }

  async function providerJson(url, init) {
    const { response, finish } = await request(url, init);
    try {
      const body = await readBounded(response, maxProviderBytes, true);
      if (!response.ok) throw new Error('provider response failed');
      const result = JSON.parse(body);
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('invalid provider response');
      return result;
    } finally {
      finish();
    }
  }

  function providerHeaders() {
    return { Authorization: `Bearer ${config.apiKey}` };
  }

  async function sendSubmission(job) {
    const endpoint = apiUrl('/videos');
    let headers = providerHeaders();
    let body;
    if (config.provider === 'openai') {
      body = new FormData();
      body.set('model', job.model);
      body.set('prompt', job.negativePrompt ? `${job.prompt}\n\nAvoid: ${job.negativePrompt}` : job.prompt);
      body.set('seconds', String(job.duration));
      body.set('size', job.ratio === '9:16' ? '720x1280' : '1280x720');
    } else {
      headers = { ...headers, 'Content-Type': 'application/json' };
      body = JSON.stringify({ model: job.model, prompt: job.prompt, negative_prompt: job.negativePrompt,
        duration: job.duration, aspect_ratio: job.ratio });
    }
    return providerJson(endpoint, { method: 'POST', headers, body });
  }

  async function pollProvider(job) {
    const endpoint = apiUrl(`/videos/${encodeURIComponent(job.providerId)}`);
    return providerJson(endpoint, { headers: providerHeaders() });
  }

  function acceptedOutputUrl(value) {
    let output;
    try { output = new URL(value); } catch { throw new Error('invalid output URL'); }
    const sameBase = output.host.toLowerCase() === config.base.host.toLowerCase();
    const allowedHost = sameBase || config.outputHosts.has(output.host.toLowerCase());
    const developmentBase = config.allowHttp && sameBase && output.origin === config.base.origin;
    if (!allowedHost || (output.protocol !== 'https:' && !developmentBase) || output.username || output.password || output.hash ||
        (privateLiteral(output.hostname) && !developmentBase)) throw new Error('forbidden output URL');
    return output;
  }

  async function downloadToFile(job, outputUrl, openAiContent = false) {
    const output = acceptedOutputUrl(outputUrl);
    const headers = openAiContent ? providerHeaders() : {};
    const { response, finish } = await request(output, { headers });
    const target = path.join(tempPath, `${job.id}.source`);
    let handle;
    let complete = false;
    try {
      if (!response.ok || response.redirected) throw new Error('video download failed');
      const stated = Number(response.headers?.get?.('content-length'));
      if (Number.isFinite(stated) && stated > maxVideoBytes) throw new Error('video too large');
      handle = await open(target, 'wx');
      if (!response.body) throw new Error('empty video');
      const reader = response.body.getReader();
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxVideoBytes) {
            await reader.cancel();
            throw new Error('video too large');
          }
          await handle.write(Buffer.from(value));
        }
      } finally {
        reader.releaseLock();
      }
      if (!size) throw new Error('empty video');
      await handle.close();
      handle = undefined;
      complete = true;
      return target;
    } finally {
      finish();
      await handle?.close().catch(() => {});
      if (!complete) await rm(target, { force: true });
    }
  }

  async function normalizeVideo(job, inputFile) {
    const directory = path.join(tempPath, job.id);
    await mkdir(directory, { recursive: true });
    const output = path.join(directory, 'normalized.mp4');
    const inputArgs = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-filter_threads', '1', '-threads', '1',
      '-xerror', '-err_detect', 'crccheck+bitstream+buffer+explode', '-max_alloc', '134217728',
      '-max_pixels', '32000000', '-protocol_whitelist', 'file,pipe', '-f', 'mp4', '-i', inputFile];
    await execute(ffmpegPath, [...inputArgs, '-an', '-f', 'null', '-'], { timeoutMs: 120000 });
    await execute(ffmpegPath, [...inputArgs, '-t', String(job.duration), '-vf',
      'scale=w=min(1920\\,iw):h=min(1920\\,ih):force_original_aspect_ratio=decrease', '-an', '-c:v', 'libx264', '-preset',
      'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-threads', '2', '-movflags', '+faststart', '-f', 'mp4', output],
    { timeoutMs: 120000 });
    const info = await stat(output);
    if (!info.isFile() || !info.size || info.size > maxVideoBytes) throw new Error('invalid normalized video');
    await rename(output, filename(job.id));
    await rm(directory, { recursive: true, force: true });
  }

  async function finishFailure(job, message) {
    job.status = 'failed';
    job.error = message;
    job.updatedAt = new Date().toISOString();
    delete job.url;
    delete job.downloadUrl;
    await rm(filename(job.id), { force: true }).catch(() => {});
    await persist(job).catch(() => {});
  }

  async function finishSuccess(job, sourceUrl, openAiContent = false) {
    const inputFile = await downloadToFile(job, sourceUrl, openAiContent);
    try {
      await normalizeVideo(job, inputFile);
    } finally {
      await rm(inputFile, { force: true });
      await rm(path.join(tempPath, job.id), { recursive: true, force: true });
    }
    job.status = 'completed';
    job.progress = 100;
    job.url = `/api/video-generations/${job.id}/video`;
    job.downloadUrl = `/api/video-generations/${job.id}/download`;
    job.updatedAt = new Date().toISOString();
    await persist(job);
  }

  function sleep(ms) {
    if (closed || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        sleeps.delete(timer);
        resolve();
      }, ms);
      timer.unref?.();
      sleeps.set(timer, resolve);
    });
  }

  async function pollUntilDone(job) {
    let retryDelayMs = Math.min(effectivePollIntervalMs, 1000);
    while (!closed && job.status !== 'completed' && job.status !== 'failed') {
      const remainingMs = Date.parse(job.deadlineAt) - now();
      if (remainingMs <= 0) {
        await finishFailure(job, 'Video generation timed out. Check the provider before retrying.');
        return;
      }
      let result;
      try {
        result = await pollProvider(job);
      } catch {
        if (closed) return;
        await sleep(Math.min(retryDelayMs, Math.max(0, Date.parse(job.deadlineAt) - now())));
        retryDelayMs = Math.min(retryDelayMs * 2, maxPollBackoffMs);
        continue;
      }
      if (closed) return;
      retryDelayMs = Math.min(effectivePollIntervalMs, 1000);
      const status = typeof result.status === 'string' ? result.status.toLowerCase() : '';
      if (!providerStatuses.has(status)) {
        await finishFailure(job, 'Provider returned an unsupported video status.');
        return;
      }
      job.updatedAt = new Date().toISOString();
      if (Number.isFinite(result.progress)) job.progress = Math.max(0, Math.min(99, Math.floor(result.progress)));
      if (['failed', 'cancelled'].includes(status)) {
        await finishFailure(job, 'Video generation failed at the provider.');
        return;
      }
      if (['completed', 'succeeded'].includes(status)) {
        try {
          if (config.provider === 'openai') {
            const content = apiUrl(`/videos/${encodeURIComponent(job.providerId)}/content`);
            await finishSuccess(job, content.href, true);
          } else {
            await finishSuccess(job, result.video_url, false);
          }
        } catch {
          if (!closed) await finishFailure(job, 'Provider output could not be validated as a video.');
        }
        return;
      }
      job.status = 'running';
      await persist(job).catch(() => {});
      await sleep(Math.min(effectivePollIntervalMs, Math.max(0, Date.parse(job.deadlineAt) - now())));
    }
  }

  async function runNew(job) {
    try {
      job.status = 'running';
      job.updatedAt = new Date().toISOString();
      await persist(job);
      const result = await sendSubmission(job);
      if (typeof result.id !== 'string' || !result.id || result.id.length > 2000) throw new Error('invalid provider task');
      job.providerId = result.id;
      await persist(job);
      const status = typeof result.status === 'string' ? result.status.toLowerCase() : 'queued';
      if (['failed', 'cancelled'].includes(status)) {
        await finishFailure(job, 'Video generation failed at the provider.');
        return;
      }
      if (['completed', 'succeeded'].includes(status)) {
        try {
          if (config.provider === 'openai') {
            await finishSuccess(job, apiUrl(`/videos/${encodeURIComponent(job.providerId)}/content`).href, true);
          } else {
            await finishSuccess(job, result.video_url, false);
          }
        } catch {
          if (!closed) await finishFailure(job, 'Provider output could not be validated as a video.');
        }
        return;
      }
      if (!providerStatuses.has(status)) throw new Error('invalid provider status');
      await pollUntilDone(job);
    } catch {
      if (closed) return;
      await finishFailure(job, job.providerId
        ? 'Video generation could not be completed. Check the provider before retrying.'
        : 'Submission outcome is uncertain. Check the provider before retrying.');
    }
  }

  function start(job, submit) {
    if (closed || workers.has(job.id)) return;
    const work = (async () => {
      try {
        await (submit ? runNew(job) : pollUntilDone(job));
      } catch {
        if (closed) return;
        await finishFailure(job, job.providerId
          ? 'Video generation could not be completed. Check the provider before retrying.'
          : 'Submission outcome is uncertain. Check the provider before retrying.');
      }
    })();
    workers.set(job.id, work);
    void work.then(() => workers.delete(job.id), () => workers.delete(job.id));
  }

  const ready = (async () => {
    await Promise.all([mkdir(jobsPath, { recursive: true }), mkdir(videosPath, { recursive: true }), mkdir(tempPath, { recursive: true })]);
    for (const name of await readdir(jobsPath)) {
      if (!name.endsWith('.json') || !uuidPattern.test(name.slice(0, -5))) continue;
      try {
        const job = JSON.parse(await readFile(path.join(jobsPath, name), 'utf8'));
        if (job.id !== name.slice(0, -5)) continue;
        jobs.set(job.id, job);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    for (const name of await readdir(tempPath)) await rm(path.join(tempPath, name), { recursive: true, force: true });
    for (const job of jobs.values()) {
      if (!['queued', 'running'].includes(job.status)) continue;
      if (job.fingerprint !== fingerprint) await finishFailure(job, 'Video provider configuration changed; submit a new request.');
      else if (config.error) await finishFailure(job, 'Video provider configuration is unavailable; submit a new request.');
      else if (!job.providerId) await finishFailure(job, 'Submission outcome is uncertain. Check the provider before retrying.');
      else {
        job.status = 'running';
        start(job, false);
      }
    }
  })();
  ready.catch(() => {});

  async function health() {
    return safeConfig(config);
  }

  async function submit(body) {
    await ready;
    if (config.error) throw new VideoError(503, config.error);
    const input = normalizeInput(body, config);
    const existing = jobs.get(input.requestId);
    if (existing) {
      if (JSON.stringify(existing.input) !== JSON.stringify(input)) throw new VideoError(409, 'requestId was already used with different input');
      return publicJob(existing);
    }
    const pending = submissions.get(input.requestId);
    if (pending) {
      if (JSON.stringify(pending.input) !== JSON.stringify(input)) throw new VideoError(409, 'requestId was already used with different input');
      return publicJob(await pending.promise);
    }
    if (reservations >= 8 || [...jobs.values()].filter((job) => ['queued', 'running'].includes(job.status)).length + reservations >= 2) {
      throw new VideoError(429, 'Video generation capacity is full');
    }
    reservations++;
    const createdAt = new Date().toISOString();
    const job = { id: input.requestId, input, shotId: input.shotId, title: input.title, prompt: input.prompt,
      negativePrompt: input.negativePrompt, duration: input.duration, ratio: input.ratio, model: config.model,
      provider: config.provider, fingerprint, status: 'queued', progress: 0, createdAt, updatedAt: createdAt,
      deadlineAt: new Date(now() + config.timeoutMs).toISOString() };
    const operation = (async () => {
      await persist(job);
      jobs.set(job.id, job);
      start(job, true);
      return job;
    })();
    submissions.set(input.requestId, { input, promise: operation });
    try {
      return publicJob(await operation);
    } finally {
      reservations--;
      submissions.delete(input.requestId);
    }
  }

  async function getJob(id) {
    await ready;
    if (typeof id !== 'string' || !uuidPattern.test(id)) throw new VideoError(400, 'Invalid video generation ID');
    const job = jobs.get(id.toLowerCase());
    if (!job) throw new VideoError(404, 'Video generation does not exist');
    return publicJob(job);
  }

  async function videoFile(id) {
    const job = await getJob(id);
    if (job.status !== 'completed') throw new VideoError(404, 'Generated video is not available');
    const target = filename(job.id);
    try {
      if (!(await stat(target)).isFile()) throw new Error();
      await access(target);
      return { job, filename: target };
    } catch {
      throw new VideoError(404, 'Generated video is not available');
    }
  }

  const router = express.Router();
  const handle = (handler) => (request, response, next) => {
    Promise.resolve().then(() => handler(request, response, next)).catch((error) => {
      if (response.headersSent) return next(error);
      const status = error instanceof VideoError ? error.status : error.type === 'entity.too.large' ? 413 : error instanceof SyntaxError ? 400 : 503;
      response.status(status).json({ error: error instanceof VideoError ? error.message : status === 400 ? 'Invalid request body' : status === 413 ? 'Request body exceeds the size limit' : 'Video service is temporarily unavailable' });
    });
  };
  router.get('/api/video-generations/health', handle(async (_request, response) => response.json(await health())));
  router.post('/api/video-generations', express.json({ limit: '16kb' }), handle(async (request, response) => {
    response.status(202).json(await submit(request.body));
  }));
  router.get('/api/video-generations/:id', handle(async (request, response) => response.json(await getJob(request.params.id))));
  const serveVideo = (download) => handle(async (request, response, next) => {
    const { job, filename: target } = await videoFile(request.params.id);
    response.type('mp4');
    if (download) response.attachment(`frameforge-${job.id}.mp4`);
    response.sendFile(target, (error) => { if (error) next(error); });
  });
  router.get('/api/video-generations/:id/video', serveVideo(false));
  router.get('/api/video-generations/:id/download', serveVideo(true));
  router.use((error, _request, response, next) => {
    if (response.headersSent) return next(error);
    const status = error.type === 'entity.too.large' ? 413 : error instanceof SyntaxError || error.status === 400 ? 400 : 503;
    response.status(status).json({ error: status === 413 ? 'Request body exceeds the size limit' : status === 400 ? 'Invalid request body' : 'Video service is temporarily unavailable' });
  });

  function close() {
    if (closePromise) return closePromise;
    closed = true;
    for (const controller of controllers) controller.abort();
    for (const [timer, resolve] of sleeps) {
      clearTimeout(timer);
      resolve();
    }
    sleeps.clear();
    closePromise = Promise.allSettled([...workers.values()]);
    return closePromise;
  }

  return { router, ready, health, submit, getJob, close };
}