import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTopicStore, generateTopics, validateTopicRequest } from './topics.js';
import { createMediaService } from './media.js';
import { createScriptService } from './scripts.js';
import { createVideoService } from './videos.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const store = createTopicStore(process.env.TOPICS_STORE_PATH || path.join(here, 'data', 'topics.json'));
const scripts = createScriptService();
const videos = createVideoService();
const port = Number(process.env.API_PORT || 3002);

app.disable('x-powered-by');
const media = createMediaService();
app.use(media.router);
app.use(videos.router);
app.use(express.json({ limit: '32kb' }));

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok', module: 'topics' });
});

app.get('/api/scripts/health', (_request, response) => {
  response.json(scripts.health());
});

app.post('/api/scripts/generate', async (request, response) => {
  try {
    response.json(await scripts.generate(request.body));
  } catch (error) {
    if (Number.isInteger(error.status) && error.status >= 400 && error.status < 600) {
      response.status(error.status).json({ error: error.message });
      return;
    }
    console.error(error);
    response.status(500).json({ error: '脚本服务暂时不可用' });
  }
});

app.get('/api/topics', async (_request, response, next) => {
  try {
    let result = await store.get();
    if (!result.topics.length) {
      const generated = await generateTopics({ category: '生活方式', count: 3 });
      result = await store.replaceTopics(generated.topics, generated.source);
    }
    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/topics/generate', async (request, response, next) => {
  try {
    const input = validateTopicRequest(request.body);
    const result = await generateTopics(input);
    const saved = await store.replaceTopics(result.topics, result.source);
    response.json({ ...saved, source: result.source });
  } catch (error) {
    if (error instanceof SyntaxError || error.message.startsWith('不支持') || error.message.startsWith('选题数量')) {
      response.status(400).json({ error: error.message || '请求格式无效' });
      return;
    }
    next(error);
  }
});

app.put('/api/topics/selected', async (request, response, next) => {
  try {
    const topicId = typeof request.body?.topicId === 'string' ? request.body.topicId : '';
    const selected = topicId
      ? await store.select(topicId)
      : await store.selectCustom(request.body?.topic);
    if (!selected) {
      response.status(404).json({ error: '选题不存在，请先重新生成选题列表' });
      return;
    }
    response.json(selected);
  } catch (error) {
    next(error);
  }
});

app.use((error, _request, response, _next) => {
  if (response.headersSent) {
    _next(error);
    return;
  }
  if (error.type === 'entity.too.large') {
    response.status(413).json({ error: '请求内容超过大小限制' });
    return;
  }
  if (error instanceof SyntaxError && error.status === 400) {
    response.status(400).json({ error: '请求 JSON 格式无效' });
    return;
  }
  console.error(error);
  response.status(500).json({ error: '选题服务暂时不可用' });
});

if (process.env.NODE_ENV !== 'test') {
  app.listen(port, '127.0.0.1', () => console.log(`Frameforge topic API listening on http://127.0.0.1:${port}`));
}

export { app };
