import express from 'express';
import ffmpegStatic from 'ffmpeg-static';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const dimensions = { '9:16': [720, 1280], '16:9': [1280, 720], '1:1': [720, 720] };
const maxBytes = 10 * 1024 * 1024;

class MediaError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireId(value) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) {
    throw new MediaError(400, 'Invalid media or render ID');
  }
  return value.toLowerCase();
}

export function validateRenderInput(body) {
  if (!body || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 200) {
    throw new MediaError(400, 'A title of 1 to 200 characters is required');
  }
  if (typeof body.ratio !== 'string' || !Object.hasOwn(dimensions, body.ratio)) throw new MediaError(400, 'Invalid video ratio');
  if (!Array.isArray(body.shots) || body.shots.length < 1 || body.shots.length > 20) {
    throw new MediaError(400, 'Provide 1 to 20 shots');
  }
  const seen = new Set();
  let total = 0;
  const shots = body.shots.map((shot) => {
    if (!shot || !Number.isSafeInteger(shot.id) || seen.has(shot.id)) {
      throw new MediaError(400, 'Shot IDs must be unique integers');
    }
    seen.add(shot.id);
    if (typeof shot.duration !== 'number' || !Number.isFinite(shot.duration) || shot.duration < 1 || shot.duration > 60) {
      throw new MediaError(400, 'Shot duration must be between 1 and 60 seconds');
    }
    if (shot.title !== undefined && (typeof shot.title !== 'string' || shot.title.length > 200)) {
      throw new MediaError(400, 'Shot title must be at most 200 characters');
    }
    total += shot.duration;
    return Object.freeze({ id: shot.id,
      ...(shot.videoId === undefined ? { imageId: requireId(shot.imageId) } : { videoId: requireId(shot.videoId) }),
      duration: shot.duration,
      ...(shot.title === undefined ? {} : { title: shot.title }) });
  });
  if (total > 180) throw new MediaError(400, 'Total duration cannot exceed 180 seconds');
  return Object.freeze({ title: body.title.trim(), ratio: body.ratio, shots: Object.freeze(shots) });
}

export function runFfmpeg(binary, args, { timeoutMs = 120000, stderrLimit = 32768 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    let stderr = '';
    let timedOut = false;
    try {
      child = spawn(binary, args, { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch {
      reject(new Error('FFmpeg could not start'));
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-stderrLimit);
    });
    child.once('error', () => {
      clearTimeout(timer);
      reject(new Error('FFmpeg could not start'));
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error('FFmpeg operation timed out'));
      else if (code !== 0) reject(new Error('FFmpeg operation failed'));
      else resolve({ stderr });
    });
  });
}

function imageInfo(bytes, type) {
  let width;
  let height;
  let format;
  if (type === 'image/png' && bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR') {
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
    format = 'png_pipe';
    let offset = 8;
    let complete = false;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset);
      const kind = bytes.toString('ascii', offset + 4, offset + 8);
      if (offset + 12 + length > bytes.length) break;
      if (kind === 'acTL') throw new MediaError(400, 'Only still images are supported');
      offset += length + 12;
      if (kind === 'IEND') {
        complete = length === 0 && offset === bytes.length;
        break;
      }
    }
    if (!complete) throw new MediaError(400, 'Incomplete or invalid PNG container');
  } else if (type === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216) {
    if (bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) {
      throw new MediaError(400, 'Incomplete JPEG container');
    }
    format = 'jpeg_pipe';
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset++] !== 255) break;
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 217 || marker === 218) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (offset + 2 > bytes.length) break;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && length >= 8) {
        height = bytes.readUInt16BE(offset + 3);
        width = bytes.readUInt16BE(offset + 5);
        break;
      }
      offset += length;
    }
  } else if (type === 'image/webp' && bytes.length >= 25 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    if (bytes.readUInt32LE(4) + 8 !== bytes.length) throw new MediaError(400, 'Incomplete or invalid WebP container');
    format = 'webp_pipe';
    const kind = bytes.toString('ascii', 12, 16);
    if (kind === 'VP8X' && bytes.length >= 30) {
      if (bytes[20] & 2) throw new MediaError(400, 'Only still images are supported');
      width = bytes.readUIntLE(24, 3) + 1;
      height = bytes.readUIntLE(27, 3) + 1;
    } else if (kind === 'VP8 ' && bytes.length >= 30 && bytes.subarray(23, 26).equals(Buffer.from([157, 1, 42]))) {
      width = bytes.readUInt16LE(26) & 16383;
      height = bytes.readUInt16LE(28) & 16383;
    } else if (kind === 'VP8L' && bytes[20] === 47) {
      const bits = bytes.readUInt32LE(21);
      width = (bits & 16383) + 1;
      height = ((bits >>> 14) & 16383) + 1;
    }
  }
  if (!format || !width || !height) throw new MediaError(400, 'Invalid image bytes or content type');
  if (width > 8192 || height > 8192 || width * height > 32000000) {
    throw new MediaError(413, 'Image dimensions exceed the supported limit');
  }
  return { width, height, format };
}

export function createMediaService({
  storePath = process.env.MEDIA_STORE_PATH || path.join(here, 'data', 'media'),
  ffmpegPath = process.env.FFMPEG_PATH || ffmpegStatic,
  execute = runFfmpeg,
  maxBacklog = 8,
  timeoutMs = 120000,
} = {}) {
  const root = path.resolve(storePath);
  const jobsPath = path.join(root, 'jobs');
  const tempPath = path.join(root, 'temp');
  const videosPath = path.join(root, 'videos');
  const jobs = new Map();
  const queue = [];
  let processing = false;
  let reservations = 0;
  let uploads = 0;
  let healthPromise;
  const idleWaiters = [];
  const run = (args, limit = timeoutMs) => execute(ffmpegPath, args, { timeoutMs: limit });
  const imagePath = (id) => path.join(root, `${requireId(id)}.png`);
  const videoPath = (id) => path.join(videosPath, `${requireId(id)}.mp4`);
  const outputPath = (id) => path.join(jobsPath, `${requireId(id)}.mp4`);

  async function persist(job) {
    const filename = path.join(jobsPath, `${job.id}.json`);
    const temporary = `${filename}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(job), { flag: 'wx' });
      await rename(temporary, filename);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  const ready = (async () => {
    await mkdir(jobsPath, { recursive: true });
    await mkdir(tempPath, { recursive: true });
    await mkdir(videosPath, { recursive: true });
    for (const filename of await readdir(jobsPath)) {
      if (!filename.endsWith('.json') || !uuidPattern.test(filename.slice(0, -5))) continue;
      try {
        const job = JSON.parse(await readFile(path.join(jobsPath, filename), 'utf8'));
        if (job.id !== filename.slice(0, -5)) continue;
        if (job.status === 'queued' || job.status === 'running') {
          job.status = 'failed';
          job.error = 'Server restarted before rendering finished. Submit a new render to retry.';
          job.updatedAt = new Date().toISOString();
          delete job.url;
          delete job.downloadUrl;
          await persist(job);
        }
        jobs.set(job.id, job);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    for (const filename of await readdir(tempPath)) {
      await rm(path.join(tempPath, filename), { recursive: true, force: true });
    }
  })();
  ready.catch(() => {});

  async function health() {
    healthPromise ??= run(['-hide_banner', '-version'], 10000).then(
      () => ({ available: true }),
      () => ({ available: false, error: 'FFmpeg is unavailable. Configure a working FFMPEG_PATH and restart the server.' }),
    );
    return healthPromise;
  }

  async function requireAvailable() {
    if (!(await health()).available) throw new MediaError(503, 'FFmpeg is unavailable');
  }

  async function existingImage(id) {
    const filename = imagePath(id);
    try {
      if (!(await stat(filename)).isFile()) throw new Error();
      await access(filename);
      return filename;
    } catch {
      throw new MediaError(404, 'Image does not exist');
    }
  }

  async function existingVideo(id) {
    const filename = videoPath(id);
    try {
      if (!(await stat(filename)).isFile()) throw new Error();
      await access(filename);
      return filename;
    } catch {
      throw new MediaError(404, 'Video does not exist');
    }
  }

  async function existingShotSource(shot) {
    return shot.videoId === undefined ? existingImage(shot.imageId) : existingVideo(shot.videoId);
  }

  async function upload(bytes, type) {
    await ready;
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new MediaError(400, 'Image body is required');
    if (bytes.length > maxBytes) throw new MediaError(413, 'Image must not exceed 10 MB');
    const info = imageInfo(bytes, type);
    await requireAvailable();
    if (uploads >= 2) throw new MediaError(503, 'Image decoder is busy. Try again shortly.');
    uploads++;
    const id = randomUUID();
    const directory = path.join(tempPath, id);
    try {
      await mkdir(directory);
      const input = path.join(directory, 'input');
      const normalized = path.join(directory, 'normalized.png');
      await writeFile(input, bytes, { flag: 'wx' });
      const decoder = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-filter_threads', '1', '-xerror', '-err_detect', 'crccheck+bitstream+buffer+explode',
        '-max_alloc', '134217728', '-max_pixels', '32000000', '-threads', '1', '-protocol_whitelist', 'file,pipe', '-f', info.format, '-i', input];
      try {
        const decoded = await run([...decoder, '-progress', 'pipe:2', '-nostats', '-an', '-f', 'null', '-'], 30000);
        const frames = [...decoded.stderr.matchAll(/(?:^|\n)frame=(\d+)/g)];
        if (!frames.length || Number(frames.at(-1)[1]) !== 1) throw new Error('Expected one complete image');
        await run([...decoder, '-vf', 'scale=w=min(1920\\,iw):h=min(1920\\,ih):force_original_aspect_ratio=decrease',
          '-frames:v', '1', '-an', '-c:v', 'png', '-threads', '1', normalized], 30000);
      } catch {
        throw new MediaError(400, 'Image could not be fully decoded');
      }
      const encoded = await readFile(normalized);
      const normalizedInfo = imageInfo(encoded, 'image/png');
      await rename(normalized, imagePath(id));
      return { id, url: `/api/media/images/${id}`, width: normalizedInfo.width, height: normalizedInfo.height };
    } finally {
      await rm(directory, { recursive: true, force: true });
      uploads--;
    }
  }

  function notifyIdle() {
    if (!processing && !queue.length && !reservations) idleWaiters.splice(0).forEach((resolve) => resolve());
  }

  async function render(job) {
    const directory = path.join(tempPath, job.id);
    try {
      job.status = 'running';
      job.updatedAt = new Date().toISOString();
      await persist(job);
      await mkdir(directory);
      const [width, height] = dimensions[job.input.ratio];
      const segments = [];
      for (const [index, shot] of job.input.shots.entries()) {
        const segment = path.join(directory, `shot-${index}.mp4`);
        const source = await existingShotSource(shot);
        const inputArgs = shot.videoId === undefined
          ? ['-loop', '1', '-framerate', '24', '-protocol_whitelist', 'file,pipe', '-i', source]
          : ['-stream_loop', '-1', '-protocol_whitelist', 'file,pipe', '-f', 'mp4', '-i', source];
        await run(['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-filter_threads', '1', '-threads', '1',
          ...inputArgs, '-t', String(shot.duration), '-an',
          '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`,
          '-r', '24', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-threads', '2', segment]);
        segments.push(`file 'shot-${index}.mp4'`);
        job.progress = Math.round(((index + 1) / job.input.shots.length) * 95);
        job.updatedAt = new Date().toISOString();
        await persist(job);
      }
      const list = path.join(directory, 'segments.txt');
      await writeFile(list, segments.join('\n'));
      const output = path.join(directory, 'output.mp4');
      await run(['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '1',
        '-protocol_whitelist', 'file,pipe', '-i', list, '-an', '-c', 'copy', '-movflags', '+faststart', output]);
      if (!(await stat(output)).size) throw new Error('Empty output');
      await rename(output, outputPath(job.id));
      job.status = 'completed';
      job.progress = 100;
      job.url = `/api/renders/${job.id}/video`;
      job.downloadUrl = `/api/renders/${job.id}/download`;
      job.updatedAt = new Date().toISOString();
      await persist(job);
    } catch {
      job.status = 'failed';
      job.error = 'Rendering failed. Check the source media and FFmpeg installation, then submit a new render.';
      job.updatedAt = new Date().toISOString();
      delete job.url;
      delete job.downloadUrl;
      await rm(outputPath(job.id), { force: true }).catch(() => {});
      await persist(job).catch(() => {});
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function drain() {
    if (processing) return;
    processing = true;
    try {
      while (queue.length) await render(queue.shift());
    } finally {
      processing = false;
      notifyIdle();
    }
  }

  async function submit(body) {
    await ready;
    const input = validateRenderInput(body);
    await requireAvailable();
    if (queue.length + reservations >= maxBacklog) throw new MediaError(503, 'Render queue is full. Try again later.');
    reservations++;
    try {
      for (const shot of input.shots) await existingShotSource(shot);
      const now = new Date().toISOString();
      const job = { id: randomUUID(), title: input.title, ratio: input.ratio, shots: input.shots,
        input, status: 'queued', progress: 0, createdAt: now, updatedAt: now };
      await persist(job);
      jobs.set(job.id, job);
      queue.push(job);
      const snapshot = structuredClone(job);
      void drain().catch(() => {});
      return snapshot;
    } finally {
      reservations--;
      notifyIdle();
    }
  }

  async function getJob(id) {
    await ready;
    const job = jobs.get(requireId(id));
    if (!job) throw new MediaError(404, 'Render does not exist');
    return structuredClone(job);
  }

  async function awaitIdle() {
    await ready;
    if (processing || queue.length || reservations) await new Promise((resolve) => idleWaiters.push(resolve));
  }

  const router = express.Router();
  const handle = (handler) => (request, response, next) => {
    Promise.resolve().then(() => handler(request, response, next)).catch((error) => {
      if (response.headersSent) return next(error);
      const statusCode = error instanceof MediaError ? error.status : error.type === 'entity.too.large' ? 413 : 503;
      response.status(statusCode).json({ error: error instanceof MediaError ? error.message : 'Media service is temporarily unavailable' });
    });
  };
  router.get('/api/media/health', handle(async (_request, response) => response.json(await health())));
  router.post('/api/media/images', (request, response, next) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(request.get('content-type')?.split(';')[0].trim().toLowerCase())) {
      response.status(400).json({ error: 'Use image/png, image/jpeg or image/webp content type' });
      return;
    }
    next();
  }, express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: maxBytes, inflate: false }),
  handle(async (request, response) => {
    response.status(201).json(await upload(request.body, request.get('content-type').split(';')[0].trim().toLowerCase()));
  }));
  router.get('/api/media/images/:id', handle(async (request, response, next) => {
    await ready;
    response.type('png').sendFile(await existingImage(request.params.id), (error) => { if (error) next(error); });
  }));
  router.post('/api/renders', express.json({ limit: '32kb' }), handle(async (request, response) => {
    response.status(202).json(await submit(request.body));
  }));
  router.get('/api/renders/:id', handle(async (request, response) => response.json(await getJob(request.params.id))));
  const serveVideo = (download) => handle(async (request, response, next) => {
    const job = await getJob(request.params.id);
    if (job.status !== 'completed') throw new MediaError(404, 'Rendered video is not available');
    const filename = outputPath(job.id);
    try { await access(filename); } catch { throw new MediaError(404, 'Rendered video is not available'); }
    response.type('mp4');
    if (download) response.attachment(`frameforge-${job.id}.mp4`);
    response.sendFile(filename, (error) => { if (error) next(error); });
  });
  router.get('/api/renders/:id/video', serveVideo(false));
  router.get('/api/renders/:id/download', serveVideo(true));
  router.use((error, _request, response, next) => {
    if (response.headersSent) return next(error);
    const statusCode = error.type === 'entity.too.large' ? 413 : error instanceof SyntaxError || error.status === 400 || error.status === 415 ? 400 : error.status === 404 ? 404 : 503;
    response.status(statusCode).json({ error: statusCode === 413 ? 'Request body exceeds the size limit' : statusCode === 400 ? 'Invalid request body' : statusCode === 404 ? 'Media file does not exist' : 'Media service is temporarily unavailable' });
  });

  return { router, ready, health, upload, submit, getJob, awaitIdle, existingImage, existingVideo };
}