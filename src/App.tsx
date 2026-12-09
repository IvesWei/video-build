import { useEffect, useRef, useState } from 'react';
import { BriefView, DraftView, defaultBrief, type Brief } from './CreatorViews';
import { VideoRender } from './VideoRender';
import { StudioSelect } from './StudioSelect';
import { isProduction, type ProductionShot } from './ShotProduction';
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  AudioLines,
  BadgeCheck,
  Check,
  ChevronDown,
  CircleHelp,
  Clapperboard,
  Clock3,
  Copy,
  Download,
  Film,
  FolderOpen,
  Image,
  Layers3,
  MoreHorizontal,
  Music2,
  Play,
  Plus,
  Settings2,
  Sparkles,
  Type,
  Trash2,
  Upload,
  WandSparkles,
  X,
} from 'lucide-react';

type Stage = 'overview' | 'ideas' | 'script' | 'characters' | 'storyboard' | 'clips' | 'edit' | 'draft' | 'export';

type Shot = ProductionShot & {
  id: number;
  title: string;
  description: string;
  duration: number;
  framing: string;
  status: 'ready' | 'draft' | 'queued';
  tone: string;
  imageId?: string;
  videoId?: string;
  videoJobId?: string;
};

type Topic = {
  id: string;
  title: string;
  type: string;
  hook: string;
  opener?: string;
  materials?: string;
  difficulty?: string;
};

type SavedDraft = {
  version: 1;
  stage: Stage;
  topic: string;
  script: string;
  shots: Shot[];
  selectedShot: number;
  visualStyle: string;
  ratio: string;
  brief?: Brief;
};

const storageKey = 'frameforge-project-v1';
const validStages: Stage[] = ['overview', 'ideas', 'script', 'characters', 'storyboard', 'clips', 'edit', 'draft', 'export'];

function parseDraft(value: unknown): SavedDraft | null {
  try {
    if (!value || typeof value !== 'object') return null;
    const draft = value as Partial<SavedDraft>;
    const shotsAreValid = Array.isArray(draft.shots) && draft.shots.every((shot) =>
      shot && typeof shot.id === 'number' && typeof shot.title === 'string' &&
      typeof shot.description === 'string' && typeof shot.duration === 'number' &&
      typeof shot.framing === 'string' && typeof shot.tone === 'string' &&
      (shot.production === undefined || isProduction(shot.production)) &&
      (shot.imageId === undefined || (typeof shot.imageId === 'string' && /^[0-9a-f-]{36}$/i.test(shot.imageId))) &&
      (shot.videoId === undefined || (typeof shot.videoId === 'string' && /^[0-9a-f-]{36}$/i.test(shot.videoId))) &&
      (shot.videoJobId === undefined || (typeof shot.videoJobId === 'string' && /^[0-9a-f-]{36}$/i.test(shot.videoJobId))) &&
      ['ready', 'draft', 'queued'].includes(shot.status),
    );
    if (draft.version !== 1 || !validStages.includes(draft.stage as Stage) ||
      typeof draft.topic !== 'string' || typeof draft.script !== 'string' || !shotsAreValid ||
      typeof draft.selectedShot !== 'number' || typeof draft.visualStyle !== 'string' ||
      typeof draft.ratio !== 'string') return null;
    if (draft.brief) {
      const brief = draft.brief;
      if (!['videoType', 'idea', 'audience', 'goal', 'materials', 'platform'].every((key) => typeof brief[key as keyof Brief] === 'string') ||
        !Number.isFinite(brief.duration) || brief.duration < 1 || brief.duration > 180) return null;
    }
    return draft as SavedDraft;
  } catch {
    return null;
  }
}

function loadDraft(): SavedDraft | null {
  try {
    return parseDraft(JSON.parse(window.localStorage.getItem(storageKey) ?? 'null'));
  } catch {
    return null;
  }
}

const stages: { id: Stage; label: string; number: string }[] = [
  { id: 'ideas', label: '选题', number: '01' },
  { id: 'script', label: '剧本', number: '02' },
  { id: 'characters', label: '视觉设定', number: '03' },
  { id: 'storyboard', label: '分镜', number: '04' },
  { id: 'clips', label: '视频素材', number: '05' },
  { id: 'edit', label: '剪辑', number: '06' },
];


const ideaOptions: Topic[] = [
  { id: 'idea-01', title: '城市的一天，从一杯咖啡开始', type: '生活方式', hook: '用四个清晨片段，讲述城市里温柔的开始。' },
  { id: 'idea-02', title: '如果老街会说话', type: '人文故事', hook: '跟随一位修伞匠，听巷子里三代人的故事。' },
  { id: 'idea-03', title: '把周末还给自己', type: '品牌短片', hook: '从关掉闹钟开始，拍一场不赶时间的逃离。' },
];

const topicCategories = ['生活方式', '人文故事', '品牌短片', '知识科普', '城市旅行', '美食探店'];

function App() {
  const importInput = useRef<HTMLInputElement>(null);
  const contentScroll = useRef<HTMLDivElement>(null);
  const [initialDraft] = useState(loadDraft);
  const [stage, setStage] = useState<Stage>('overview');
  const [brief, setBrief] = useState<Brief>(initialDraft?.brief ?? defaultBrief);
  const [topic, setTopic] = useState(initialDraft?.topic ?? '');
  const [customTopic, setCustomTopic] = useState('');
  const [topics, setTopics] = useState<Topic[]>(ideaOptions);
  const [topicCategory, setTopicCategory] = useState('生活方式');
  const [topicKeywords, setTopicKeywords] = useState('');
  const [topicSource, setTopicSource] = useState<'model' | 'built-in' | 'offline'>('offline');
  const [topicBusy, setTopicBusy] = useState(false);
  const [topicChosen, setTopicChosen] = useState(false);
  const [script, setScript] = useState(initialDraft?.script ?? '');
  const [shots, setShots] = useState<Shot[]>(initialDraft?.shots ?? []);
  const [selectedShot, setSelectedShot] = useState(Math.max(0, Math.min(initialDraft?.selectedShot ?? 0, (initialDraft?.shots ?? []).length - 1)));
  const [visualStyle, setVisualStyle] = useState(initialDraft?.visualStyle ?? '暖胶片');
  const [exportOpen, setExportOpen] = useState(false);
  const [exported, setExported] = useState(false);
  const [ratio, setRatio] = useState(initialDraft?.ratio ?? '9:16 竖屏');
  const [saved, setSaved] = useState(true);
  const [shotEditorOpen, setShotEditorOpen] = useState(false);
  const [editingShotId, setEditingShotId] = useState<number | null>(null);
  const [shotDraft, setShotDraft] = useState({ title: '', description: '', duration: 5, framing: '中景 · 固定' });
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (contentScroll.current) contentScroll.current.scrollTop = 0;
  }, [stage]);

  useEffect(() => {
    try {
      const draft: SavedDraft = { version: 1, stage, topic, script, shots, selectedShot, visualStyle, ratio, brief };
      window.localStorage.setItem(storageKey, JSON.stringify(draft));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }, [stage, topic, script, shots, selectedShot, visualStyle, ratio, brief]);

  useEffect(() => {
    let active = true;
    fetch('/api/topics')
      .then(async (response) => {
        if (!response.ok) throw new Error('topic api unavailable');
        return response.json() as Promise<{ topics: Topic[]; selectedTopicId: string | null; source: 'model' | 'built-in' }>;
      })
      .then((result) => {
        if (!active || !Array.isArray(result.topics)) return;
        setTopics(result.topics);
        setTopicSource(result.source);
      })
      .catch(() => {
        if (active) setTopicSource('offline');
      });
    return () => { active = false; };
  }, []);

  const generateTopicOptions = async () => {
    if (topicBusy) return;
    setTopicBusy(true);
    try {
      const response = await fetch('/api/topics/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: topicCategory, keywords: topicKeywords || brief.idea, audience: brief.audience, goal: brief.goal, materials: brief.materials, duration: brief.duration, platform: brief.platform, count: 3 }),
      });
      const result = await response.json() as { topics?: Topic[]; source?: 'model' | 'built-in'; error?: string };
      if (!response.ok || !result.topics?.length) throw new Error(result.error ?? '选题生成失败');
      setTopics(result.topics);
      setTopicChosen(false);
      setTopicSource(result.source ?? 'built-in');
      notify(result.source === 'model' ? 'AI 选题已生成' : '内置选题建议已生成');
    } catch (error) {
      notify(error instanceof Error && error.message !== 'Failed to fetch' ? error.message : '选题服务未启动，请先启动后端服务');
    } finally {
      setTopicBusy(false);
    }
  };

  const selectTopic = async (selected: Topic) => {
    setTopic(selected.title);
    setTopicChosen(true);
    try {
      const response = await fetch('/api/topics/selected', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selected.id ? { topicId: selected.id } : { topic: selected }),
      });
      if (!response.ok) throw new Error('选题已在本地选择；启动后端后可同步保存');
      notify('已选择并保存选题');
    } catch {
      notify('选题已在本地选择；后端服务未连接');
    }
  };

  const totalDuration = shots.reduce((total, shot) => total + shot.duration, 0);

  const openShotEditor = (shot?: Shot) => {
    setShotEditorOpen(true);
    setEditingShotId(shot?.id ?? null);
    setShotDraft(shot
      ? { title: shot.title, description: shot.description, duration: shot.duration, framing: shot.framing }
      : { title: '', description: '', duration: 5, framing: '中景 · 固定' });
  };

  const saveShot = () => {
    const title = shotDraft.title.trim();
    if (!title) {
      notify('请先填写镜头标题');
      return;
    }
    const values = { ...shotDraft, title, duration: Math.max(1, Math.min(60, shotDraft.duration || 1)) };
    if (editingShotId === null) {
      const tones = ['shot-orange', 'shot-blue', 'shot-green', 'shot-pink', 'shot-lilac'];
      setShots((current) => [...current, { ...values, id: Date.now(), status: 'draft', tone: tones[current.length % tones.length] }]);
    } else {
      setShots((current) => current.map((shot) => shot.id === editingShotId ? { ...shot, ...values, ...(shot.production ? { productionStale: true } : {}) } : shot));
    }
    setEditingShotId(null);
    setShotEditorOpen(false);
    notify(editingShotId === null ? '镜头已添加并保存' : '镜头修改已保存');
  };

  const deleteShot = () => {
    if (editingShotId === null) return;
    const deletedIndex = shots.findIndex((shot) => shot.id === editingShotId);
    setShots((current) => current.filter((shot) => shot.id !== editingShotId));
    setSelectedShot((current) => Math.max(0, Math.min(current > deletedIndex ? current - 1 : current, shots.length - 2)));
    setEditingShotId(null);
    setShotEditorOpen(false);
    notify('镜头已删除');
  };

  const moveShot = (draggedId: number, targetId: number) => {
    if (draggedId === targetId) return;
    const from = shots.findIndex((shot) => shot.id === draggedId);
    const to = shots.findIndex((shot) => shot.id === targetId);
    if (from < 0 || to < 0) return;
    setShots((current) => {
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
    setSelectedShot(to);
  };

  const exportProject = () => {
    const draft: SavedDraft = { version: 1, stage: 'overview', topic, script, shots, selectedShot, visualStyle, ratio, brief };
    const blob = new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${topic.trim().replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 48) || 'frameforge-project'}.json`;
    link.click();
    URL.revokeObjectURL(url);
    notify('项目备份文件已导出');
  };

  const importProject = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const imported = parseDraft(JSON.parse(await file.text()));
      if (!imported) throw new Error('invalid project file');
      setStage(imported.stage);
      setTopic(imported.topic);
      setScript(imported.script);
      setShots(imported.shots);
      setSelectedShot(Math.max(0, Math.min(imported.selectedShot, imported.shots.length - 1)));
      setVisualStyle(imported.visualStyle);
      setRatio(imported.ratio);
      setBrief(imported.brief ?? defaultBrief);
      notify('项目备份已恢复');
    } catch {
      notify('无法读取项目文件，请选择有效的 Frameforge JSON 备份');
    }
  };

  const notify = (message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(''), 2800);
  };

  const updateShot = (id: number, update: Partial<Shot>) => {
    setShots((current) => current.map((shot) => shot.id === id ? { ...shot, ...update } : shot));
  };

  const adoptVideo = (id: number, videoId: string, duration: number) => {
    setShots((current) => current.map((shot) => shot.id === id ? {
      ...shot, videoId, duration,
      ...(shot.production && shot.duration !== duration ? { productionStale: true } : {}),
    } : shot));
  };

  const runGeneration = (id: number) => {
    const index = shots.findIndex((shot) => shot.id === id);
    if (index >= 0) setSelectedShot(index);
    setStage('draft');
    notify('请在草稿工作台的对应镜头中配置并提交文字生成视频请求');
  };

  const renderStage = () => {
    switch (stage) {
      case 'overview':
        return <BriefView brief={brief} onChange={setBrief} onStart={() => { setTopic(brief.idea.trim()); setStage('draft'); }} onIdeas={() => { setTopicCategory(brief.videoType === '商品或店铺介绍' ? '品牌短片' : brief.videoType === '口播讲解' ? '知识科普' : brief.videoType === '故事短片' ? '人文故事' : '生活方式'); setStage('ideas'); }} />;
      case 'draft':
        return <DraftView topic={topic} brief={brief} script={script} shots={shots} selected={selectedShot} ratio={ratio} visualStyle={visualStyle} onScript={(value) => { setScript(value); setShots((current) => current.map((shot) => shot.production ? { ...shot, productionStale: true } : shot)); }} onSelect={setSelectedShot} onEdit={(shot) => openShotEditor(shots.find((item) => item.id === shot.id))} onAdd={() => openShotEditor()} onImage={(id, imageId) => updateShot(id, { imageId, videoId: undefined })} onVideo={adoptVideo} onUsePhoto={(id) => updateShot(id, { videoId: undefined })} onVideoJob={(id, videoJobId) => updateShot(id, { videoJobId: videoJobId ?? undefined })} onProduction={(id, production) => updateShot(id, { production, productionStale: true })} onAdvanced={() => setStage('script')} onExport={() => setStage('export')} onGenerated={(content) => { setScript(content.script); setShots(content.shots); setSelectedShot(0); }} />;
      case 'export':
        return <VideoRender title={topic} shots={shots} ratio={ratio} onRatio={setRatio} onEdit={() => setStage('draft')} onBackup={exportProject} />;
      case 'ideas':
        return <section className="stage-body">
          <div className="section-heading"><div><span className="eyebrow">从灵感出发</span><h1>这支视频，想讲什么？</h1><p>选择内容方向，输入关键词，生成并保存选题。</p></div><button className="button button-dark" disabled={topicBusy} onClick={generateTopicOptions}><WandSparkles size={16} /> {topicBusy ? '正在生成…' : '生成选题'}</button></div>
          <div className="topic-controls"><StudioSelect label="内容类型" value={topicCategory} onValueChange={setTopicCategory} options={topicCategories.map((category) => ({ value: category, label: category }))} /><label className="topic-keywords"><span>关键词</span><input value={topicKeywords} onChange={(event) => setTopicKeywords(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void generateTopicOptions(); }} placeholder="选填，例如：夜市、老街、咖啡" /></label><span className={`topic-source ${topicSource}`}>{topicSource === 'model' ? 'AI 模型生成' : topicSource === 'built-in' ? '服务端内置建议' : '本地示例'}</span></div>
          <div className="idea-grid">{topics.map((idea, index) => <button className={`idea-card ${['idea-coral', 'idea-sage', 'idea-lilac'][index % 3]} ${topicChosen && topic === idea.title ? 'selected' : ''}`} key={idea.id} onClick={() => void selectTopic(idea)}><span className="idea-mark">{String(index + 1).padStart(2, '0')}</span><span className="idea-type">{idea.type}</span><span className="idea-title">{idea.title}</span><span className="idea-hook">{idea.hook}</span><span className="idea-detail"><b>开头</b>{idea.opener ?? idea.hook}</span><span className="idea-detail"><b>素材</b>{idea.materials ?? '素材要求待确认'}</span><span className="idea-detail"><b>制作难点</b>{idea.difficulty ?? '制作难点待确认'}</span><span className="idea-select">{topicChosen && topic === idea.title ? <><Check size={14} /> 已选择</> : <>选择这个主题 <ArrowRight size={14} /></>}</span></button>)}</div>
          <div className="custom-topic"><div><span className="eyebrow">自己来定</span><h3>已有一个明确想法？</h3></div><input aria-label="自定义选题" value={customTopic} placeholder="例如：一座小城的四季早餐" onChange={(event) => setCustomTopic(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && customTopic.trim()) { void selectTopic({ id: '', title: customTopic.trim(), type: topicCategory, hook: '自定义选题' }); setCustomTopic(''); setStage('draft'); } }} /><button className="icon-button bordered" aria-label="保存并进入草稿" onClick={() => { if (!customTopic.trim()) { notify('请先输入一个选题'); return; } void selectTopic({ id: '', title: customTopic.trim(), type: topicCategory, hook: '自定义选题' }); setCustomTopic(''); setStage('draft'); }}><ArrowRight size={18} /></button></div>
          <div className="stage-footer"><button className="text-button" onClick={() => setStage('overview')}><ArrowLeft size={14} /> 调整创作需求</button><button className="button button-lime" disabled={!topicChosen} onClick={() => setStage('draft')}>用这个主题建立草稿 <ArrowRight size={16} /></button></div>
        </section>;
      case 'script':
        return <section className="stage-body">
          <div className="section-heading"><div><span className="eyebrow">02 / 剧本</span><h1>先把故事写下来。</h1><p>围绕「{topic}」整理旁白和叙事节奏。</p></div><button className="button button-dark" onClick={() => setStage('draft')}><Sparkles size={16} /> AI 剧本与分镜</button></div>
          <div className="script-workspace"><div className="script-paper"><div className="paper-top"><span>旁白草稿</span><button className="icon-button" aria-label="复制剧本" title="复制剧本" onClick={() => { void navigator.clipboard?.writeText(script); notify('剧本已复制'); }}><Copy size={16} /></button></div><textarea aria-label="编辑旁白剧本" value={script} onChange={(event) => setScript(event.target.value)} /><div className="paper-bottom"><span><Type size={14} /> {script.length} 字</span><span><Clock3 size={14} /> 目标 {brief.duration} 秒</span></div></div><aside className="script-notes"><span className="eyebrow">本次创作需求</span><h3>{brief.videoType}</h3><p>受众：{brief.audience}</p><p>目标：{brief.goal}</p><p>素材：{brief.materials}</p><p>平台：{brief.platform}</p></aside></div>
          <div className="stage-footer"><button className="text-button" onClick={() => setStage('draft')}><ArrowLeft size={15} /> 返回草稿</button><button className="button button-lime" onClick={() => setStage(brief.videoType === '故事短片' ? 'characters' : 'storyboard')}>编辑镜头 <ArrowRight size={16} /></button></div>
        </section>;
      case 'characters':
        return <section className="stage-body">
          <div className="section-heading"><div><span className="eyebrow">03 / 视觉设定</span><h1>定下这支片子的气质。</h1><p>建立一致的角色与画面参考，后续镜头会沿用这套设定。</p></div><button className="button button-dark" onClick={() => notify('参考图生成为本地演示操作')}><Image size={16} /> 添加参考图</button></div>
          <div className="visual-layout"><article className="character-panel"><div className="character-art"><div className="portrait-shape"><div className="portrait-head" /><div className="portrait-body" /></div><span className="art-label">角色参考 · 尚未生成</span></div><div className="character-copy"><div><span className="eyebrow">主角 01</span><h2>清晨的城市漫游者</h2></div><button className="icon-button" aria-label="更多角色操作"><MoreHorizontal size={20} /></button><p>一位二十多岁的年轻女性，穿着简洁的米色风衣，独自享受清晨的城市时光。神情松弛，自然，不看镜头。</p><div className="character-tags"><span>自然光</span><span>米色风衣</span><span>生活感</span></div></div></article><div className="style-panel"><div className="panel-title"><div><span className="eyebrow">画面基调</span><h3>视觉方向</h3></div><Settings2 size={18} /></div><div className="style-swatches"><button className={`swatch ${visualStyle === '暖胶片' ? 'selected' : ''}`} aria-label="暖胶片色调" aria-pressed={visualStyle === '暖胶片'} onClick={() => setVisualStyle('暖胶片')}><span className="swatch-img swatch-film" /><b>暖胶片</b><small>柔和 · 怀旧</small></button><button className={`swatch ${visualStyle === '清透自然' ? 'selected' : ''}`} aria-label="清透自然色调" aria-pressed={visualStyle === '清透自然'} onClick={() => setVisualStyle('清透自然')}><span className="swatch-img swatch-clear" /><b>清透自然</b><small>明亮 · 克制</small></button><button className={`swatch ${visualStyle === '都市夜色' ? 'selected' : ''}`} aria-label="都市夜色风格" aria-pressed={visualStyle === '都市夜色'} onClick={() => setVisualStyle('都市夜色')}><span className="swatch-img swatch-night" /><b>都市夜色</b><small>冷调 · 电影感</small></button></div><label className="field-label" htmlFor="visual-prompt">补充描述</label><textarea className="prompt-box" id="visual-prompt" defaultValue="35mm 胶片质感，轻微颗粒，柔和逆光，低饱和暖色调。" /><div className="style-note"><BadgeCheck size={15} /> {visualStyle}设定会应用到全部分镜</div></div></div>
          <div className="stage-footer"><button className="text-button" onClick={() => setStage('script')}><ArrowLeft size={15} /> 返回剧本</button><button className="button button-lime" onClick={() => setStage('storyboard')}>保存视觉设定 <ArrowRight size={16} /></button></div>
        </section>;
      case 'storyboard':
        return <section className="stage-body">
          <div className="section-heading"><div><span className="eyebrow">04 / 分镜设计</span><h1>故事，拆成一个个镜头。</h1><p>{shots.length} 个镜头 · 预计时长 {totalDuration} 秒</p></div><button className="button button-dark" onClick={() => openShotEditor()}><Plus size={16} /> 添加镜头</button></div>
          <div className="storyboard-grid">{shots.map((shot, index) => <article className={`story-card ${selectedShot === index ? 'active' : ''}`} key={shot.id} onClick={() => setSelectedShot(index)}><div className={`story-image ${shot.tone}`}><span className="shot-number">{String(index + 1).padStart(2, '0')}</span><button className="preview-play" aria-label={`预览${shot.title}`} onClick={(event) => { event.stopPropagation(); notify('分镜预览为静态示意'); }}><Play size={15} fill="currentColor" /></button><span className="image-caption">画面示意</span></div><div className="story-card-body"><div className="story-card-title"><h3>{shot.title}</h3><button className="icon-button" aria-label={`编辑${shot.title}`} onClick={(event) => { event.stopPropagation(); openShotEditor(shot); }}><MoreHorizontal size={18} /></button></div><p>{shot.description}</p><div className="shot-meta"><span>{shot.framing}</span><span>{shot.duration} 秒</span></div></div></article>)}</div>
          <div className="stage-footer"><button className="text-button" onClick={() => setStage('characters')}><ArrowLeft size={15} /> 返回视觉设定</button><button className="button button-lime" onClick={() => setStage('clips')}>确认分镜 <ArrowRight size={16} /></button></div>
        </section>;
      case 'clips':
        return <section className="stage-body">
          <div className="section-heading"><div><span className="eyebrow">高级编辑 / 视频素材</span><h1>为镜头生成视频。</h1><p>文字生成视频在草稿工作台按镜头配置；是否可用取决于服务端模型配置。</p></div></div>
          <div className="clip-list">{shots.map((shot, index) => <article className="clip-row" key={shot.id}><div className={`clip-thumb ${shot.tone}`}><span>{String(index + 1).padStart(2, '0')}</span><Image size={19} /></div><div className="clip-copy"><h3>{shot.title}</h3><p>{shot.description}</p><div className="clip-params"><span>{shot.duration}s</span><span>文字生成视频</span></div></div><div className="clip-status">{shot.videoId ? <span className="status-ready"><Check size={13} /> 视频已采用</span> : shot.videoJobId ? <span className="status-queued"><Clock3 size={13} />任务状态见草稿</span> : <span className="status-draft">待配置</span>}<button className="button button-outline" onClick={() => runGeneration(shot.id)}><Play size={14} />打开生成设置</button></div></article>)}</div>
          <div className="demo-callout"><CircleHelp size={16} /><span>此处不再创建演示任务。请进入草稿工作台查看模型配置状态，并在对应镜头提交文字生成请求。</span></div>
          <div className="stage-footer"><button className="text-button" onClick={() => setStage('storyboard')}><ArrowLeft size={15} /> 返回分镜</button><button className="button button-lime" onClick={() => setStage('edit')}>进入剪辑 <ArrowRight size={16} /></button></div>
        </section>;
      case 'edit':
        return <section className="stage-body edit-stage">
          <div className="section-heading"><div><span className="eyebrow">高级编辑 / 时间线</span><h1>调整镜头顺序与时长。</h1></div><button className="button button-lime" onClick={() => setStage('export')}><ArrowDownToLine size={16} /> 导出检查</button></div>
          <div className="preview-editor"><div className="preview-canvas"><div className={`preview-art ${shots[selectedShot]?.tone ?? 'shot-orange'}`}><span>{shots[selectedShot]?.title ?? '画面预览'}</span><button aria-label="播放预览" onClick={() => notify('当前镜头尚无视频素材')}><Play size={20} fill="currentColor" /></button><small>00:00 / 00:{String(totalDuration).padStart(2, '0')}</small></div><div className="preview-toolbar"><button className="icon-button" aria-label="播放"><Play size={16} /></button><span>预览窗口</span><button className="ratio-button" onClick={() => setRatio(ratio.startsWith('9:16') ? '16:9 横屏' : '9:16 竖屏')}>{ratio}<ChevronDown size={13} /></button></div></div><aside className="inspector"><div className="panel-title"><h3>项目设置</h3><Settings2 size={17} /></div><label className="field-label" htmlFor="project-title">片名</label><input className="inspector-input" id="project-title" value={topic} onChange={(event) => setTopic(event.target.value)} /><label className="field-label">画幅</label><div className="segmented"><button className={ratio.startsWith('9:16') ? 'on' : ''} onClick={() => setRatio('9:16 竖屏')}>9:16</button><button className={ratio.startsWith('16:9') ? 'on' : ''} onClick={() => setRatio('16:9 横屏')}>16:9</button><button className={ratio.startsWith('1:1') ? 'on' : ''} onClick={() => setRatio('1:1 方形')}>1:1</button></div><div className="inspector-stat"><span>片长</span><b>00:{String(totalDuration).padStart(2, '0')}</b></div><div className="inspector-stat"><span>镜头</span><b>{shots.length} 个</b></div></aside></div>
          <div className="timeline"><div className="timeline-head"><div><span className="eyebrow">时间线</span><span className="timeline-time">00:00 ───────────────────────────────────── 00:{String(totalDuration).padStart(2, '0')}</span></div><button className="icon-button bordered" aria-label="时间线选项"><MoreHorizontal size={18} /></button></div><div className="track-row"><span className="track-label"><Film size={14} /> 画面</span><div className="track-content">{shots.map((shot, index) => <button className={`timeline-clip ${shot.tone} ${selectedShot === index ? 'selected' : ''}`} key={shot.id} draggable onDragStart={(event) => event.dataTransfer.setData('text/plain', String(shot.id))} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); moveShot(Number(event.dataTransfer.getData('text/plain')), shot.id); }} onClick={() => setSelectedShot(index)} onDoubleClick={() => openShotEditor(shot)} title="拖动排序，双击编辑"><span>{String(index + 1).padStart(2, '0')}</span><b>{shot.title}</b><small>{shot.duration}s</small></button>)}<button className="add-clip" aria-label="添加镜头" onClick={() => openShotEditor()}><Plus size={17} /></button></div></div><div className="track-row"><span className="track-label"><AudioLines size={14} /> 旁白</span><button className="audio-clip" onClick={() => notify('旁白音轨尚未生成')}><span>旁白 · 点击添加音频</span><div className="waveform">{Array.from({ length: 44 }, (_, index) => <i key={index} style={{ height: `${10 + ((index * 17) % 25)}px` }} />)}</div></button></div><div className="track-row"><span className="track-label"><Music2 size={14} /> 音乐</span><button className="music-clip" onClick={() => notify('音乐音轨尚未添加')}><Plus size={14} /> 添加背景音乐</button></div></div>
          <div className="stage-footer"><button className="text-button" onClick={() => setStage('clips')}><ArrowLeft size={15} /> 返回素材</button><span className="autosave"><BadgeCheck size={14} /> {saved ? '项目已保存到此设备' : '保存失败，请检查浏览器存储空间'}</span></div>
        </section>;
      default:
        return <section className="stage-body overview-stage">
          <div className="welcome-row"><div><span className="eyebrow">创作工作台 / 项目 01</span><h1>每个好故事，都值得一支片子。</h1><p>从一句灵感开始，把它一步步变成影像。</p></div><button className="button button-lime" onClick={() => setStage('ideas')}><Plus size={17} /> 开始新创作</button></div>
          <div className="project-board"><div className="project-main"><div className="project-art"><span className="film-tag"><Clapperboard size={13} /> 正在创作</span><div className="sun-disc" /><div className="cityline"><i /><i /><i /><i /><i /><i /></div><div className="project-art-copy"><span>FRAME 001 · 城市切片</span><b>早晨，<br />从一杯咖啡开始。</b></div><span className="project-art-index">01 — {String(shots.length).padStart(2, '0')}</span></div><div className="project-summary"><div><span className="eyebrow">当前项目</span><h2>{topic}</h2><p>生活方式短片 <i /> {ratio} <i /> 约 {totalDuration} 秒</p></div><button className="button button-dark" onClick={() => setStage('storyboard')}>继续编辑 <ArrowRight size={15} /></button></div></div><aside className="project-aside"><div className="aside-top"><span className="eyebrow">制作进度</span><span>2 / 6</span></div><div className="progress-track"><i /></div><div className="progress-list"><button className="progress-item done" onClick={() => setStage('ideas')}><span><Check size={12} /></span><b>选题确认</b><small>已完成</small></button><button className="progress-item done" onClick={() => setStage('script')}><span><Check size={12} /></span><b>剧本初稿</b><small>已完成</small></button><button className="progress-item current" onClick={() => setStage('characters')}><span>03</span><b>视觉设定</b><small>进行中</small></button><button className="progress-item" onClick={() => setStage('storyboard')}><span>04</span><b>分镜设计</b><small>待开始</small></button><button className="progress-item" onClick={() => setStage('clips')}><span>05</span><b>视频素材</b><small>待开始</small></button><button className="progress-item" onClick={() => setStage('edit')}><span>06</span><b>剪辑与导出</b><small>待开始</small></button></div><button className="text-button all-steps" onClick={() => setStage('ideas')}>查看全部步骤 <ArrowRight size={14} /></button></aside></div>
          <div className="overview-bottom"><div className="bottom-heading"><div><span className="eyebrow">项目镜头</span><h2>分镜预览</h2></div><button className="text-button" onClick={() => setStage('storyboard')}>查看全部 <ArrowRight size={14} /></button></div><div className="shot-strip">{shots.slice(0, 3).map((shot, index) => <button className="mini-shot" key={shot.id} onClick={() => { setSelectedShot(index); setStage('storyboard'); }}><span className={`mini-shot-image ${shot.tone}`}><small>{String(index + 1).padStart(2, '0')}</small><Play size={14} fill="currentColor" /></span><b>{shot.title}</b><small>{shot.duration} 秒 · {shot.framing}</small></button>)}<button className="add-shot" onClick={() => setStage('storyboard')}><Plus size={18} /><span>添加镜头</span></button></div></div>
          <div className="demo-footnote"><Sparkles size={14} /><span>当前为可交互的产品原型，AI 生成、媒体上传和真实导出需接入对应服务。</span></div>
        </section>;
    }
  };

  return <div className="app-shell">
    <aside className="sidebar"><div className="brand"><span className="brand-mark"><Clapperboard size={18} /></span><span>frameforge<small>AI VIDEO STUDIO</small></span></div><div className="workspace-switch"><span className="workspace-avatar">S</span><span><b>Studio workspace</b><small>个人空间</small></span><ChevronDown size={14} /></div><span className="nav-label">工作区</span><button className={`nav-item ${stage === 'overview' ? 'active' : ''}`} onClick={() => setStage('overview')}><Layers3 size={17} />创作需求</button><button className="nav-item" onClick={() => notify('素材库尚未接入媒体存储')}><FolderOpen size={17} />素材库</button><span className="nav-label project-nav-label">当前草稿</span><button className="recent-project active" title={topic || '未命名创作'} onClick={() => setStage('draft')}><span className="recent-dot" /><span className="recent-title">{topic || '未命名创作'}</span><MoreHorizontal size={16} /></button><div className="sidebar-spacer" /><div className="storage-box"><div className="storage-icon"><Film size={16} /></div><b>当前设备</b><p>{saved ? '草稿已在浏览器保存' : '本地存储不可用'}</p><button onClick={() => setStage('overview')}>调整创作需求 <ArrowRight size={13} /></button></div></aside>
    <main className="main-area"><header className="topbar"><div className="breadcrumbs"><button onClick={() => setStage('overview')}>我的项目</button><span>/</span><b>{topic || '未命名创作'}</b></div><div className="topbar-right"><span className={`save-state ${saved ? '' : 'save-error'}`}><i /> {saved ? '已保存到此设备' : '本地存储不可用'}</span><button className="icon-button" aria-label="导入项目备份" title="导入项目备份" onClick={() => importInput.current?.click()}><Upload size={16} /></button><button className="icon-button" aria-label="导出项目备份" title="导出项目备份" onClick={exportProject}><Download size={16} /></button><button className="button button-outline export-top" onClick={() => setStage('export')}><ArrowDownToLine size={15} /> 导出检查</button></div></header>
      <nav className="creator-nav" aria-label="创作视图"><button className={stage === 'overview' || stage === 'ideas' ? 'active' : ''} onClick={() => setStage('overview')}>创作需求</button><button className={stage !== 'overview' && stage !== 'ideas' && stage !== 'export' ? 'active' : ''} onClick={() => setStage('draft')}>草稿工作台</button><button className={stage === 'export' ? 'active' : ''} onClick={() => setStage('export')}>导出检查</button></nav>
      {!['overview', 'ideas', 'draft', 'export'].includes(stage) && <div className="workflow-bar"><button className="text-button" onClick={() => setStage('draft')}><ArrowLeft size={14} /> 返回草稿</button>{stages.filter((item) => item.id !== 'ideas' && (item.id !== 'characters' || brief.videoType === '故事短片')).map((item) => <button className={`workflow-step ${stage === item.id ? 'current' : ''}`} key={item.id} onClick={() => setStage(item.id)}><b>{item.label}</b></button>)}</div>}
      <div ref={contentScroll} className="content-scroll">{renderStage()}</div>
    </main>
    <input ref={importInput} className="file-input-hidden" type="file" accept="application/json,.json" aria-label="选择项目备份" onChange={importProject} />
    {shotEditorOpen && <div className="modal-backdrop" role="presentation" onClick={() => setShotEditorOpen(false)}><section className="export-modal shot-editor-modal" role="dialog" aria-modal="true" aria-labelledby="shot-editor-title" onClick={(event) => event.stopPropagation()}><div className="modal-head"><div><span className="eyebrow">分镜编辑</span><h2 id="shot-editor-title">{editingShotId === null ? '添加镜头' : '编辑镜头'}</h2></div><button className="icon-button" aria-label="关闭" onClick={() => setShotEditorOpen(false)}><X size={19} /></button></div><label className="field-label" htmlFor="shot-title">镜头标题</label><input className="inspector-input shot-editor-input" id="shot-title" autoFocus value={shotDraft.title} onChange={(event) => setShotDraft((current) => ({ ...current, title: event.target.value }))} placeholder="例如：晨光落在街角" /><label className="field-label" htmlFor="shot-description">画面描述</label><textarea className="prompt-box shot-editor-description" id="shot-description" value={shotDraft.description} onChange={(event) => setShotDraft((current) => ({ ...current, description: event.target.value }))} placeholder="描述镜头内容、人物动作和环境" /><div className="shot-editor-fields"><div><label className="field-label" htmlFor="shot-duration">时长（秒）</label><input className="inspector-input shot-editor-input" id="shot-duration" type="number" min="1" max="60" value={shotDraft.duration} onChange={(event) => setShotDraft((current) => ({ ...current, duration: Number(event.target.value) }))} /></div><div><label className="field-label" htmlFor="shot-framing">景别与运镜</label><input className="inspector-input shot-editor-input" id="shot-framing" value={shotDraft.framing} onChange={(event) => setShotDraft((current) => ({ ...current, framing: event.target.value }))} /></div></div><div className="shot-editor-actions">{editingShotId !== null && <button className="button button-danger" onClick={deleteShot}><Trash2 size={14} /> 删除镜头</button>}<button className="button button-lime" onClick={saveShot}><Check size={15} /> 保存镜头</button></div></section></div>}
    {exportOpen && <div className="modal-backdrop" role="presentation" onClick={() => setExportOpen(false)}><section className="export-modal" role="dialog" aria-modal="true" aria-labelledby="export-title" onClick={(event) => event.stopPropagation()}><div className="modal-head"><div><span className="eyebrow">完成制作</span><h2 id="export-title">导出你的影片</h2></div><button className="icon-button" aria-label="关闭" onClick={() => setExportOpen(false)}><X size={19} /></button></div>{exported ? <div className="export-success"><span><Check size={22} /></span><h3>导出设置已准备好</h3><p>当前为前端演示，接入渲染服务后即可下载视频文件。</p><button className="button button-dark" onClick={() => setExportOpen(false)}>完成</button></div> : <><div className="export-preview"><div className="export-preview-art shot-orange"><Play size={20} fill="currentColor" /></div><div><b>{topic}</b><span>{shots.length} 个镜头 · 约 {totalDuration} 秒</span></div></div><label className="field-label">画幅比例</label><div className="export-options"><button className={ratio.startsWith('9:16') ? 'selected' : ''} onClick={() => setRatio('9:16 竖屏')}><span className="ratio-shape portrait" />竖屏 <small>9:16</small></button><button className={ratio.startsWith('16:9') ? 'selected' : ''} onClick={() => setRatio('16:9 横屏')}><span className="ratio-shape landscape" />横屏 <small>16:9</small></button><button className={ratio.startsWith('1:1') ? 'selected' : ''} onClick={() => setRatio('1:1 方形')}><span className="ratio-shape square" />方形 <small>1:1</small></button></div><label className="field-label" htmlFor="resolution">分辨率</label><div className="select-wrap"><select id="resolution" defaultValue="1080p"><option>720p</option><option>1080p</option><option>4K</option></select><ChevronDown size={15} /></div><div className="export-detail"><span>格式 <b>MP4 · H.264</b></span><span>预计大小 <b>约 18 MB</b></span></div><button className="button button-lime export-confirm" onClick={() => setExported(true)}><ArrowDownToLine size={16} /> 准备导出</button><p className="export-disclaimer">导出功能将在接入视频渲染服务后生成可下载文件。</p></>}</section></div>}
    {notice && <div className="toast"><Check size={15} /> {notice}</div>}
  </div>;
}

export default App;
