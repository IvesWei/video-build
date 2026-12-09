import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const categories = ['生活方式', '人文故事', '品牌短片', '知识科普', '城市旅行', '美食探店'];
const angles = [
  { frame: '从一个日常细节打开故事', hook: '跟随一个熟悉的小瞬间，发现日常里被忽略的情绪。' },
  { frame: '用一次人物相遇推动叙事', hook: '让两个不同的生活片段相遇，留下一个有温度的转折。' },
  { frame: '以一天的时间变化串联画面', hook: '从清晨到夜晚，用时间变化串起一段完整体验。' },
  { frame: '从一个反差问题引出答案', hook: '先提出一个出乎意料的问题，再用真实细节慢慢回答。' },
  { frame: '聚焦一个具体的人和选择', hook: '把镜头交给一个有细节的人，让观众看见选择背后的理由。' },
  { frame: '用一个地方讲述生活方式', hook: '走进一个有记忆点的地点，讲述它与人的关系。' },
];

function cleanText(value, maxLength = 120) {
  return typeof value === 'string' ? value.trim().replace(/[<>]/g, '').slice(0, maxLength) : '';
}

export function validateTopicRequest(body = {}) {
  const category = cleanText(body.category, 40);
  const keywords = cleanText(body.keywords, 160);
  const audience = cleanText(body.audience, 80);
  const platform = cleanText(body.platform, 40);
  const goal = cleanText(body.goal, 80);
  const materials = cleanText(body.materials, 100);
  const duration = Number(body.duration ?? 30);
  const count = Number(body.count ?? 3);
  if (category && !categories.includes(category)) throw new Error('不支持的选题类型');
  if (!Number.isInteger(count) || count < 1 || count > 6) throw new Error('选题数量需为 1 到 6');
  if (!Number.isFinite(duration) || duration < 1 || duration > 180) throw new Error('选题数量及目标时长需在支持范围内');
  return { category: category || '生活方式', keywords, audience, platform, goal, materials, duration, count };
}

export function parseTopicList(value, count = 3) {
  const decoded = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(decoded)) throw new Error('模型返回的选题格式无效');
  const topics = decoded.slice(0, count).map((topic) => {
    const title = cleanText(topic?.title, 80);
    const hook = cleanText(topic?.hook, 220);
    const category = cleanText(topic?.category, 40);
    if (!title || !hook || !categories.includes(category)) return null;
    return { id: randomUUID(), title, type: category, hook,
      opener: cleanText(topic?.opener, 160) || hook,
      materials: cleanText(topic?.materials, 160) || '素材要求待确认',
      difficulty: cleanText(topic?.difficulty, 160) || '制作难点待确认' };
  }).filter(Boolean);
  if (!topics.length) throw new Error('模型没有返回有效选题');
  return topics;
}

function createBuiltInTopics(input) {
  const subject = input.keywords || input.category;
  const titles = [`${subject}，我最想分享的三个细节`, `关于${subject}，先说一个容易忽略的地方`, `${subject}的一天：从开始到结束`, `${subject}，和我原来想的不一样`, `第一次了解${subject}，我会先问这三个问题`, `${subject}，让我想留下来的一个理由`];
  return angles.slice(0, input.count).map((angle, index) => ({
    id: randomUUID(),
    title: titles[index % titles.length],
    type: input.category,
    opener: `今天用${input.duration}秒，带你看看${subject}。`,
    materials: input.materials && input.materials !== '暂无素材' ? `${input.materials}，另需补充旁白` : '建议准备 3 张相关照片或 3 段短视频，加一段旁白',
    difficulty: index === 2 ? '需要补齐开始、过程与结束的画面' : '需要具体细节支撑内容，避免只有泛泛介绍',
    hook: input.audience
      ? `${angle.hook}面向${input.audience}${input.platform ? `，适合${input.platform}发布。` : '。'}${input.goal ? `创作目标：${input.goal}。` : ''}`
      : `${angle.hook}${input.platform ? `适合${input.platform}发布。` : ''}${input.goal ? `创作目标：${input.goal}。` : ''}`,
  }));
}

async function createModelTopics(input, env, fetchImpl) {
  const endpoint = `${(env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`;
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || 'gpt-4o-mini',
      temperature: 0.8,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: '你是面向非专业创作者的中文短视频选题策划。输出严格 JSON 对象，结构为 {"topics":[{"title":"...","category":"...","hook":"核心观点","opener":"开头第一句话或画面","materials":"所需素材","difficulty":"具体制作难点"}]}。category 必须是提供的类别之一。结合受众、用途、现有素材、平台与时长。标题具体可拍摄，不得用抽象策划方法代替选题，不预测播放量。' },
        { role: 'user', content: JSON.stringify({ ...input, allowedCategories: categories }) },
      ],
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`选题模型请求失败 (${response.status}): ${detail.slice(0, 300)}`);
  }
  const result = await response.json();
  const content = result.choices?.[0]?.message?.content;
  if (!content) throw new Error('选题模型未返回内容');
  const parsed = JSON.parse(content);
  return parseTopicList(parsed.topics, input.count);
}

export async function generateTopics(body, options = {}) {
  const input = validateTopicRequest(body);
  const env = options.env ?? process.env;
  if (env.OPENAI_API_KEY) {
    return { topics: await createModelTopics(input, env, options.fetchImpl ?? fetch), source: 'model' };
  }
  return { topics: createBuiltInTopics(input), source: 'built-in' };
}

export function createTopicStore(filePath) {
  const resolvedPath = path.resolve(filePath);

  async function read() {
    try {
      const value = JSON.parse(await readFile(resolvedPath, 'utf8'));
      if (!value || !Array.isArray(value.topics)) throw new Error('invalid topic data');
      return {
        topics: value.topics,
        selectedTopicId: typeof value.selectedTopicId === 'string' ? value.selectedTopicId : null,
        source: value.source === 'model' ? 'model' : 'built-in',
      };
    } catch (error) {
      if (error.code === 'ENOENT') return { topics: [], selectedTopicId: null, source: 'built-in' };
      throw error;
    }
  }

  async function write(value) {
    await mkdir(path.dirname(resolvedPath), { recursive: true });
    const tempPath = `${resolvedPath}.${process.pid}.tmp`;
    await writeFile(tempPath, JSON.stringify(value, null, 2), 'utf8');
    await rename(tempPath, resolvedPath);
  }

  return {
    async get() {
      return read();
    },
    async replaceTopics(topics, source = 'built-in') {
      const current = await read();
      const next = { topics, selectedTopicId: current.selectedTopicId, source };
      if (next.selectedTopicId && !topics.some((topic) => topic.id === next.selectedTopicId)) {
        next.selectedTopicId = null;
      }
      await write(next);
      return next;
    },
    async select(topicId) {
      const current = await read();
      if (!current.topics.some((topic) => topic.id === topicId)) return null;
      const next = { ...current, selectedTopicId: topicId };
      await write(next);
      return next;
    },
    async selectCustom(value) {
      const title = cleanText(value?.title, 80);
      if (!title) return null;
      const type = categories.includes(value?.type) ? value.type : '生活方式';
      const existing = (await read()).topics.find((topic) => topic.title === title && topic.type === type);
      const current = await read();
      const selected = existing ?? { id: randomUUID(), title, type, hook: cleanText(value?.hook, 220) || '自定义选题' };
      const topics = existing ? current.topics : [...current.topics, selected].slice(-30);
      const next = { ...current, topics, selectedTopicId: selected.id };
      await write(next);
      return next;
    },
  };
}

export { categories };
