import { ArrowRight, FileText, Film, Image, MessageSquare, Pencil, Plus, Settings2 } from 'lucide-react';
import { StudioSelect } from './StudioSelect';
import { ImageUpload } from './VideoRender';
import { ScriptGenerator } from './ScriptGenerator';
import { ShotProduction, type Production, type ProductionShot } from './ShotProduction';
import { VideoGenerator } from './VideoGenerator';

export type Brief = {
  videoType: string;
  idea: string;
  audience: string;
  goal: string;
  materials: string;
  duration: number;
  platform: string;
};

export const defaultBrief: Brief = {
  videoType: '生活记录', idea: '', audience: '朋友与同好', goal: '记录与分享',
  materials: '暂无素材', duration: 30, platform: '抖音',
};

type ShotView = ProductionShot & { id: number; title: string; description: string; duration: number; tone: string; framing: string; status: 'ready' | 'draft' | 'queued'; imageId?: string; videoId?: string; videoJobId?: string };

export function BriefView({ brief, onChange, onStart, onIdeas }: {
  brief: Brief; onChange: (brief: Brief) => void; onStart: () => void; onIdeas: () => void;
}) {
  const tasks = [
    { name: '口播讲解', hint: '知识、观点与经验', icon: MessageSquare },
    { name: '商品或店铺介绍', hint: '产品卖点与到店体验', icon: Image },
    { name: '生活记录', hint: '照片、经历与日常', icon: Film },
    { name: '故事短片', hint: '人物、场景与故事', icon: FileText },
  ];
  return <section className="stage-body creator-brief">
    <div className="section-heading"><div><span className="eyebrow">创作需求</span><h1>先写下你的想法。</h1></div></div>
    <label className="field-label" htmlFor="brief-idea">你想讲什么？</label>
    <textarea id="brief-idea" className="prompt-box brief-idea" value={brief.idea} placeholder="例如：介绍我家附近的早餐店，重点是现做豆浆和包子，语气自然，不要像广告。" maxLength={1000} onChange={(event) => onChange({ ...brief, idea: event.target.value })} />
    <div className="idea-count">{brief.idea.length} / 1000</div>
    <span className="field-label" id="video-type-label">视频类型</span>
    <div className="task-choices" role="group" aria-labelledby="video-type-label">{tasks.map(({ name, hint, icon: Icon }) => <button key={name} title={hint} aria-pressed={brief.videoType === name} className={brief.videoType === name ? 'chosen' : ''} onClick={() => onChange({ ...brief, videoType: name })}><Icon size={18} /><b>{name}</b></button>)}</div>
    <div className="brief-fields">
      <label>给谁看<input value={brief.audience} maxLength={80} onChange={(event) => onChange({ ...brief, audience: event.target.value })} /></label>
      <StudioSelect label="想达到什么目的" value={brief.goal} onValueChange={(goal) => onChange({ ...brief, goal })} options={['记录与分享', '分享知识', '吸引关注', '促进咨询或购买'].map((goal) => ({ value: goal, label: goal }))} />
      <StudioSelect label="手里有什么素材" value={brief.materials} onValueChange={(materials) => onChange({ ...brief, materials })} options={['暂无素材', '有照片', '有视频', '有文案', '有照片和视频'].map((materials) => ({ value: materials, label: materials }))} />
    </div>
    <details className="brief-more"><summary><Settings2 size={14} /> 更多设置</summary><div className="brief-fields"><StudioSelect label="发布平台" value={brief.platform} onValueChange={(platform) => onChange({ ...brief, platform })} options={['抖音', '小红书', '视频号', '其他'].map((platform) => ({ value: platform, label: platform }))} /><StudioSelect label="目标时长" value={String(brief.duration)} onValueChange={(duration) => onChange({ ...brief, duration: Number(duration) })} options={[15, 30, 60, 90, 180].map((duration) => ({ value: String(duration), label: `${duration} 秒` }))} /></div></details>
    <div className="stage-footer"><button className="text-button" onClick={onIdeas}>还没想法，帮我找方向 <ArrowRight size={15} /></button><button className="button button-lime" disabled={!brief.idea.trim()} onClick={onStart}>建立创作草稿 <ArrowRight size={16} /></button></div>
  </section>;
}

export function DraftView({ topic, brief, script, shots, selected, ratio, visualStyle, onScript, onSelect, onEdit, onAdd, onImage, onVideo, onUsePhoto, onVideoJob, onAdvanced, onExport, onGenerated, onProduction }: {
  topic: string; brief: Brief; script: string; shots: ShotView[]; selected: number;
  onScript: (script: string) => void; onSelect: (index: number) => void;
  onEdit: (shot: ShotView) => void; onAdd: () => void; onAdvanced: () => void; onExport: () => void;
  onImage: (id: number, imageId: string) => void;
  onVideo: (id: number, videoId: string, duration: number) => void;
  onUsePhoto: (id: number) => void;
  onVideoJob: (id: number, jobId: string | null) => void;
  onGenerated: (content: { script: string; shots: ShotView[] }) => void;
  ratio: string; visualStyle: string; onProduction: (id: number, production: Production) => void;
}) {
  const activeShot = shots[selected];
  return <section className="stage-body creator-draft">
    <div className="section-heading"><div><span className="eyebrow">创作草稿</span><h1>{topic || '未命名创作'}</h1><p>{brief.videoType} · {brief.audience} · 目标 {brief.duration} 秒</p></div><button className="button button-outline" onClick={onAdvanced}><Settings2 size={15} /> 高级编辑</button></div>
    <ScriptGenerator topic={topic} brief={brief} script={script} shots={shots} ratio={ratio} visualStyle={visualStyle} onApply={onGenerated} />
    <div className="draft-workspace"><div className="draft-copy"><label className="field-label" htmlFor="draft-script">文案</label><textarea id="draft-script" value={script} placeholder="写下这条视频的旁白或对白" onChange={(event) => onScript(event.target.value)} /><small>{script.length} 字</small></div><div className="draft-preview"><span className="field-label">镜头素材</span>{activeShot?.videoId ? <video className="uploaded-preview" controls preload="metadata" src={`/api/video-generations/${activeShot.videoId}/video`} aria-label={`${activeShot.title}已采用的视频`} /> : activeShot?.imageId ? <img className="uploaded-preview" src={`/api/media/images/${activeShot.imageId}`} alt={activeShot.title} /> : <div className="draft-scene"><FileText size={24} /><b>{activeShot?.title ?? '还没有镜头'}</b><p>{activeShot?.description ?? '尚未添加画面描述'}</p><span>尚未上传照片</span></div>}{activeShot?.videoId && activeShot.imageId && <button className="text-button" onClick={() => onUsePhoto(activeShot.id)}><Image size={15} />改用已上传照片</button>}<div className="draft-strip">{shots.map((shot, index) => <button key={shot.id} aria-label={`镜头 ${index + 1}：${shot.title}`} aria-pressed={index === selected} className={index === selected ? 'active' : ''} onClick={() => onSelect(index)}>{index + 1}<small>{shot.duration}s</small></button>)}</div></div></div>
    <div className="draft-list-heading"><h2>镜头 <span>{shots.length}</span></h2><button className="text-button" onClick={onAdd}><Plus size={16} /> 添加镜头</button></div>
    <div className="draft-shot-list">{shots.map((shot, index) => <div key={shot.id}><span>{String(index + 1).padStart(2, '0')}</span><div><b>{shot.title}</b><p>{shot.description}</p><small>{shot.duration} 秒</small><ShotProduction shot={shot} onChange={(production) => onProduction(shot.id, production)} /><ImageUpload key={shot.id} shot={shot} onUploaded={(imageId) => onImage(shot.id, imageId)} /><VideoGenerator shotId={shot.id} title={shot.title} description={shot.description} duration={shot.duration} ratio={ratio} videoPrompt={shot.production?.videoPrompt} negativePrompt={shot.production?.negativePrompt} productionStale={shot.productionStale} videoJobId={shot.videoJobId} onJob={onVideoJob} onAdopt={onVideo} /></div><button className="icon-button bordered" title={`修改镜头：${shot.title}`} aria-label={`修改镜头：${shot.title}`} onClick={() => onEdit(shot)}><Pencil size={16} /></button></div>)}</div>
    <div className="demo-callout"><FileText size={16} /><span>照片可合成真实视频。生成的文案与分镜需要核实；配音、字幕与 AI 图片尚未接入。</span></div>
    <div className="stage-footer"><span>{shots.length} 个镜头 · 当前 {shots.reduce((sum, shot) => sum + shot.duration, 0)} 秒</span><button className="button button-lime" onClick={onExport}>检查导出条件 <ArrowRight size={16} /></button></div>
  </section>;
}

