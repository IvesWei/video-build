import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createScriptService, generateScript, getScriptHealth, loadScriptSkills, validateScriptDraft, validateScriptRequest } from './scripts.js';

const request = (duration = 10, extras = {}) => ({
  title: '街角早餐',
  brief: { idea: '记录早餐店开门前的准备', videoType: '生活记录', audience: '附近居民', goal: '介绍店铺', materials: '店内照片', duration, platform: '视频号' },
  ...extras,
});
const legacy = (duration = 10) => ({
  script: '清晨，店门打开前，准备工作已经开始。',
  shots: [
    { title: '蒸笼准备', description: '拍摄店员整理蒸笼的过程。', duration: 5, framing: '中景' },
    { title: '开门迎客', description: '记录店门打开和店内环境。', duration: duration - 5, framing: '全景' },
  ],
});
const proDraft = (duration = 10) => {
  const first = Math.floor(duration / 2);
  const second = duration - first;
  const narration = '清晨，店门打开前，准备工作已经开始。';
  const makeProduction = (seconds, line, purpose) => ({
    purpose,
    subject: 'A breakfast shop worker in a dark green apron, sleeves rolled above the wrists.',
    setting: 'A compact breakfast shop kitchen at dawn, with a steel counter and stacked bamboo steamers.',
    action: 'The worker checks the steamer lid and settles it squarely on the counter.',
    camera: 'Medium close-up at counter height; one slow push-in, then hold still.',
    lighting: 'Soft cool dawn window light balanced by one warm practical over the counter.',
    continuity: 'Keep the green apron, bamboo steamer, steel counter, screen direction, and cool-warm light consistent.',
    firstFrame: 'The worker stands behind the steel counter with one hand beside the closed bamboo steamer.',
    lastFrame: 'The worker has settled the lid and pauses with both hands clear of the steamer.',
    narration: line,
    sound: 'Silent; no generated speech or music. Kitchen ambience is only a post-production note.',
    videoPrompt: `Documentary-style medium close-up of the same breakfast shop worker in a dark green apron at a steel counter at dawn. The worker checks a bamboo steamer lid and sets it squarely down in one calm action. Cool window light balances a warm counter practical; slow push-in, then a steady hold. Preserve the worker, prop, counter, and screen direction. ${purpose}`,
    negativePrompt: 'Extra fingers, changing apron color, duplicated steamer, illegible signage, abrupt camera shake.',
    beats: [{ start: 0, end: seconds, action: 'The worker checks the lid and settles it onto the steamer.' }],
  });
  return {
    script: narration,
    shots: [
      { title: '蒸笼准备', description: '店员在开门前检查蒸笼并整理台面，动作从容具体，交代早餐店清晨备餐的真实状态；镜头关注手部与蒸汽，呈现营业前有序准备的氛围。镜头保持稳定，让准备动作和环境信息一目了然。', duration: first, framing: '中近景，平视', production: makeProduction(first, narration, 'This opening image sets the quiet pre-opening rhythm.') },
      { title: '静候开门', description: '店员将蒸笼盖放稳后停顿片刻，镜头留出整洁台面和待营业的空间作为段落收束；环境保持安静，形成即将迎客的明确停顿。镜头保持稳定，让准备动作和环境信息一目了然。', duration: second, framing: '中景，平视', production: makeProduction(second, '', 'This closing image holds on the ready counter before customers arrive.') },
    ],
  };
};
const response = (value) => new Response(JSON.stringify({ choices: [{ message: { content: typeof value === 'string' ? value : JSON.stringify(value) } }] }), { status: 200 });
const env = { OPENAI_API_KEY: 'test-secret', OPENAI_BASE_URL: 'https://llm.test/v1', OPENAI_MODEL: 'test-model' };

async function startApp(context) {
  const oldMode = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  const { app } = await import('./index.js');
  if (oldMode === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = oldMode;
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const requestFetch = globalThis.fetch;
  return (url, options) => requestFetch(`${base}${url}`, options);
}

test('validates legacy requests and optional aspect ratio/style controls', () => {
  assert.equal(validateScriptRequest(request()).brief.duration, 10);
  assert.equal(validateScriptRequest(request()).aspectRatio, '9:16');
  assert.equal(validateScriptRequest(request()).visualStyle, '自然纪实');
  assert.equal(validateScriptRequest(request(10, { aspectRatio: '1:1', visualStyle: '胶片纪实' })).aspectRatio, '1:1');
  for (const value of [null, [], { ...request(), title: [] }, { ...request(), brief: null }, request(10, { aspectRatio: '4:3' }), request(10, { visualStyle: 'x'.repeat(101) }), { ...request(), brief: { ...request().brief, duration: 181 } }]) {
    assert.throws(() => validateScriptRequest(value), (error) => error.status === 400);
  }
  assert.deepEqual(validateScriptDraft(legacy(), 10), legacy());
  assert.throws(() => validateScriptDraft(legacy(), 10, { professional: true }), /结构无效/);
});

test('rejects request fields with invalid types or lengths', () => {
  const brief = request().brief;
  const invalids = [
    { ...request(), title: 7 },
    { ...request(), title: 'x'.repeat(201) },
    { ...request(), brief: { ...brief, idea: null } },
    { ...request(), brief: { ...brief, idea: 'x'.repeat(1001) } },
    { ...request(), brief: { ...brief, videoType: 7 } },
    { ...request(), brief: { ...brief, videoType: 'x'.repeat(81) } },
    { ...request(), brief: { ...brief, audience: 7 } },
    { ...request(), brief: { ...brief, audience: 'x'.repeat(81) } },
    { ...request(), brief: { ...brief, goal: false } },
    { ...request(), brief: { ...brief, goal: 'x'.repeat(201) } },
    { ...request(), brief: { ...brief, materials: [] } },
    { ...request(), brief: { ...brief, materials: 'x'.repeat(501) } },
    { ...request(), brief: { ...brief, platform: {} } },
    { ...request(), brief: { ...brief, platform: 'x'.repeat(81) } },
    { ...request(), brief: { ...brief, duration: '2' } },
    { ...request(), aspectRatio: 42 },
    { ...request(), visualStyle: {} },
  ];
  for (const invalid of invalids) {
    assert.throws(() => validateScriptRequest(invalid), (error) => error.status === 400);
  }
});

test('health exposes availability and model without credentials', () => {
  assert.deepEqual(getScriptHealth({}), { available: false });
  assert.deepEqual(getScriptHealth(env), { available: true, model: 'test-model' });
  assert.doesNotMatch(JSON.stringify(getScriptHealth(env)), /test-secret/);
});

test('professional validation enforces schema, durations, beats, prompt length, and narration alignment', () => {
  assert.deepEqual(validateScriptDraft(proDraft(), 10, { professional: true }), proDraft());
  const concise = proDraft();
  concise.shots[0].description = '店员放稳蒸笼盖，镜头停留在台面。';
  assert.deepEqual(validateScriptDraft(concise, 10, { professional: true }), concise);
  const invalids = [];
  let empty = structuredClone(proDraft()); empty.shots[0].description = ''; invalids.push(empty);
  empty = structuredClone(proDraft()); empty.script = ''; invalids.push(empty);
  let value = structuredClone(proDraft()); delete value.shots[0].production.camera; invalids.push(value);
  value = structuredClone(proDraft()); value.shots[0].production.beats[0].end--; invalids.push(value);
  value = structuredClone(proDraft()); value.shots[0].production.beats[0].action = ''; invalids.push(value);
  value = structuredClone(proDraft()); value.shots[0].production.videoPrompt = 'short'; invalids.push(value);
  value = structuredClone(proDraft()); value.shots[0].production.narration = 'x'.repeat(26); invalids.push(value);
  value = structuredClone(proDraft()); value.shots[0].duration = 13; invalids.push(value);
  value = structuredClone(proDraft()); value.script = 'mismatch'; invalids.push(value);
  for (const invalid of invalids) assert.throws(() => validateScriptDraft(invalid, 10, { professional: true }), (error) => error.status === 502);
});

test('loads only the two bounded local skills and fails closed when either is missing or invalid', async () => {
  const skills = await loadScriptSkills();
  assert.deepEqual(skills.map(({ metadata }) => metadata.id), ['cinematic-script', 'video-storyboard']);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'frameforge-skills-'));
  try {
    await assert.rejects(loadScriptSkills(directory), (error) => error.status === 503);
    await mkdir(path.join(directory, 'cinematic-script'), { recursive: true });
    await writeFile(path.join(directory, 'cinematic-script', 'SKILL.md'), '# Invalid\nid: wrong\nversion: 1.0.0\nname: Invalid\n\nbody');
    await assert.rejects(loadScriptSkills(directory), (error) => error.status === 503);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('injects both skills on generation and returns stable skill metadata', async () => {
  let calls = 0;
  const result = await generateScript(request(), { env, fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, 'https://llm.test/v1/chat/completions');
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'test-model');
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.match(body.messages[0].content, /## Narrative arc rule/);
    assert.match(body.messages[0].content, /## Timed beat rule/);
    assert.match(body.messages[0].content, /不得编造产品功效/);
    assert.match(body.messages[0].content, /至少一镜 narration 必须/);
    return response(proDraft());
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result.draft, proDraft());
  assert.deepEqual(result.skills, [
    { id: 'cinematic-script', version: '1.0.0', name: 'Cinematic Scriptwriting' },
    { id: 'video-storyboard', version: '1.0.0', name: 'Production Video Storyboard' },
  ]);
});

test('accepts fenced JSON and performs at most one repair with skills and sanitized reason', async () => {
  const fenced = `\`\`\`json\n${JSON.stringify(proDraft())}\n\`\`\``;
  assert.deepEqual((await generateScript(request(), { env, fetchImpl: async () => response(fenced) })).draft, proDraft());
  let calls = 0;
  const repaired = await generateScript(request(), { env, fetchImpl: async (_url, options) => {
    calls++;
    const messages = JSON.parse(options.body).messages;
    assert.match(messages[0].content, /## Narrative arc rule/);
    if (calls === 1) return response(`prose\n${fenced}`);
    assert.match(messages.at(-1).content, /未通过本地结构校验/);
    assert.doesNotMatch(messages.at(-1).content, /prose/);
    return response(proDraft());
  } });
  assert.equal(calls, 2);
  assert.deepEqual(repaired.draft, proDraft());
  calls = 0;
  await assert.rejects(generateScript(request(), { env, fetchImpl: async () => { calls++; return response({ invalid: true }); } }), (error) => error.status === 502);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(generateScript(request(), { env, fetchImpl: async () => { calls++; throw new Error('private network'); } }), (error) => error.status === 502 && !/private network/.test(error.message));
  assert.equal(calls, 1);
});

test('missing credentials or missing skills fail without provider calls', async () => {
  let called = false;
  await assert.rejects(generateScript(request(), { env: {}, fetchImpl: async () => { called = true; } }), (error) => error.status === 503 && /OPENAI_API_KEY/.test(error.message));
  await assert.rejects(generateScript(request(), { env, loadSkills: async () => { throw Object.assign(new Error('missing'), { status: 503 }); }, fetchImpl: async () => { called = true; } }), (error) => error.status === 503);
  assert.equal(called, false);
});

test('provider response size and malformed envelopes fail safely without retry', async () => {
  for (const providerResponse of [
    response('x'.repeat(256 * 1024)),
    new Response(JSON.stringify({ choices: [{ message: {} }] }), { status: 200 }),
  ]) {
    let calls = 0;
    await assert.rejects(generateScript(request(), { env, fetchImpl: async () => {
      calls++;
      return providerResponse;
    } }), (error) => error.status === 502 && !/test-secret|oversized|invalid model content/.test(error.message));
    assert.equal(calls, 1);
  }
});

test('provider errors are safe and service concurrency slots are released', async () => {
  const service = createScriptService({ env, fetchImpl: async () => { throw new Error('private network'); } });
  await assert.rejects(service.generate(request()), (error) => error.status === 502 && !/private network/.test(error.message));
  const working = createScriptService({ env, fetchImpl: async () => response(proDraft()) });
  assert.equal((await working.generate(request())).source, 'model');
});

test('service allows only two in-flight generations and releases slots after failure', async () => {
  let releaseGate;
  let resolveTwoStarted;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const twoStarted = new Promise((resolve) => { resolveTwoStarted = resolve; });
  let calls = 0;
  const concurrent = createScriptService({ env, maxInFlight: 2, fetchImpl: async () => {
    calls++;
    if (calls === 2) resolveTwoStarted();
    await gate;
    return response(proDraft());
  } });
  const first = concurrent.generate(request());
  const second = concurrent.generate(request());
  await twoStarted;
  await assert.rejects(concurrent.generate(request()), (error) => error.status === 429);
  releaseGate();
  const results = await Promise.all([first, second]);
  assert.equal(results.length, 2);
  assert.equal(calls, 2);

  let shouldFail = true;
  let recoveryCalls = 0;
  const recovering = createScriptService({ env, fetchImpl: async () => {
    recoveryCalls++;
    if (shouldFail) throw new Error('temporary provider failure');
    return response(proDraft());
  } });
  await assert.rejects(recovering.generate(request()), (error) => error.status === 502);
  shouldFail = false;
  assert.equal((await recovering.generate(request())).source, 'model');
  assert.equal(recoveryCalls, 2);
});

test('HTTP route returns the professional model draft and validates request errors', async (context) => {
  const http = await startApp(context);
  const oldKey = process.env.OPENAI_API_KEY;
  const oldModel = process.env.OPENAI_MODEL;
  const oldFetch = globalThis.fetch;
  try {
    delete process.env.OPENAI_API_KEY;
    assert.deepEqual(await (await http('/api/scripts/health')).json(), { available: false });
    const invalid = await http('/api/scripts/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...request(), brief: null }) });
    assert.equal(invalid.status, 400);
    process.env.OPENAI_API_KEY = 'route-test-key';
    process.env.OPENAI_MODEL = 'route-test-model';
    globalThis.fetch = async () => response(proDraft());
    const generated = await http('/api/scripts/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request()) });
    assert.equal(generated.status, 200);
    assert.deepEqual(await generated.json(), { source: 'model', model: 'route-test-model', draft: proDraft(), duration: 10, skills: [
      { id: 'cinematic-script', version: '1.0.0', name: 'Cinematic Scriptwriting' },
      { id: 'video-storyboard', version: '1.0.0', name: 'Production Video Storyboard' },
    ] });
  } finally {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = oldModel;
    globalThis.fetch = oldFetch;
  }
});