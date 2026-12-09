import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTopicStore, generateTopics, parseTopicList, validateTopicRequest } from './topics.js';

test('validates and normalizes topic generation input', () => {
  assert.deepEqual(validateTopicRequest({ category: '美食探店', keywords: '  夜市  ', count: 2 }), {
    category: '美食探店', keywords: '夜市', audience: '', platform: '', goal: '', materials: '', duration: 30, count: 2,
  });
  assert.throws(() => validateTopicRequest({ category: '未知类型' }), /不支持/);
  assert.throws(() => validateTopicRequest({ count: 7 }), /1 到 6/);
});

test('generates clearly labeled built-in topics without model credentials', async () => {
  const result = await generateTopics({ category: '城市旅行', keywords: '老街', count: 3 }, { env: {} });
  assert.equal(result.source, 'built-in');
  assert.equal(result.topics.length, 3);
  assert.equal(result.topics[0].type, '城市旅行');
  assert.match(result.topics[0].title, /老街/);
  assert.ok(result.topics.every((topic) => topic.id && topic.hook));
});

test('uses an OpenAI-compatible text endpoint when configured', async () => {
  let requestUrl = '';
  let requestBody;
  const result = await generateTopics({ category: '生活方式', count: 1 }, {
    env: { OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: 'https://llm.test/v1', OPENAI_MODEL: 'test-model' },
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestBody = JSON.parse(options.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ topics: [
        { title: '一盏灯亮起之前', category: '生活方式', hook: '跟随早餐店开门前的准备。' },
      ] }) } }] }), { status: 200 });
    },
  });
  assert.equal(requestUrl, 'https://llm.test/v1/chat/completions');
  assert.equal(requestBody.model, 'test-model');
  assert.equal(result.source, 'model');
  assert.equal(result.topics[0].title, '一盏灯亮起之前');
});

test('rejects malformed model topic output', () => {
  assert.throws(() => parseTopicList([{ title: '', category: '生活方式', hook: '' }]), /有效选题/);
});

test('persists generated topics and selected topic to an atomic JSON store', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'frameforge-topics-'));
  const storePath = path.join(directory, 'topics.json');
  try {
    const store = createTopicStore(storePath);
    const topic = { id: 'topic-1', title: '在地铁到站前', type: '生活方式', hook: '记录通勤间隙。' };
    await store.replaceTopics([topic]);
    const selected = await store.select(topic.id);
    assert.equal(selected.selectedTopicId, topic.id);
    assert.deepEqual(await store.get(), selected);
    assert.equal(JSON.parse(await readFile(storePath, 'utf8')).topics[0].id, topic.id);
    assert.equal(await store.select('missing'), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('stores and selects a custom topic while rejecting an empty title', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'frameforge-custom-topic-'));
  try {
    const store = createTopicStore(path.join(directory, 'topics.json'));
    assert.equal(await store.selectCustom({ title: '   ' }), null);
    const result = await store.selectCustom({ title: '  城市里的第一班公交  ', type: '人文故事', hook: '跟拍第一班公交的乘客。' });
    assert.equal(result.topics[0].title, '城市里的第一班公交');
    assert.equal(result.topics[0].type, '人文故事');
    assert.equal(result.selectedTopicId, result.topics[0].id);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('uses creator brief in suggestions and rejects invalid durations', async () => {
  const result = await generateTopics({ category: '美食探店', keywords: '早餐店', audience: '附近居民', goal: '促进咨询或购买', materials: '有照片', platform: '视频号', duration: 60 }, { env: {} });
  assert.match(result.topics[0].opener, /60秒/);
  assert.match(result.topics[0].materials, /有照片/);
  assert.match(result.topics[0].hook, /附近居民/);
  assert.match(result.topics[0].hook, /视频号/);
  assert.match(result.topics[0].hook, /促进咨询或购买/);
  assert.ok(result.topics.every((topic) => topic.difficulty));
  assert.throws(() => validateTopicRequest({ duration: 0 }), /目标时长/);
  assert.throws(() => validateTopicRequest({ duration: 'invalid' }), /目标时长/);
});

test('preserves rich topic metadata and supports legacy model output', () => {
  const topic = { title: '早餐店开门前', category: '美食探店', hook: '准备一天的第一笼包子。', opener: '早上五点，谁已经开始忙了？', materials: '厨房与蒸笼的照片', difficulty: '需要拍摄授权' };
  const [parsed] = parseTopicList([topic]);
  assert.equal(parsed.opener, topic.opener);
  assert.equal(parsed.materials, topic.materials);
  assert.equal(parsed.difficulty, topic.difficulty);
  const [legacy] = parseTopicList([{ title: topic.title, category: topic.category, hook: topic.hook }]);
  assert.equal(legacy.opener, topic.hook);
  assert.equal(legacy.materials, '素材要求待确认');
});

test('returns distinct built-in titles at maximum requested count', async () => {
  const result = await generateTopics({ category: '生活方式', count: 6 }, { env: {} });
  assert.equal(new Set(result.topics.map((topic) => topic.title)).size, 6);
});