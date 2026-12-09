import { useState } from 'react';
import { Copy, Download } from 'lucide-react';

export type Production = {
  purpose: string; subject: string; setting: string; action: string; camera: string;
  lighting: string; continuity: string; firstFrame: string; lastFrame: string;
  narration: string; sound: string; videoPrompt: string; negativePrompt: string;
  beats: { start: number; end: number; action: string }[];
};
export type SkillVersion = { id: string; version: string; name: string };
export type ProductionShot = { production?: Production; productionStale?: boolean; generationSkills?: SkillVersion[] };
const fields: { key: Exclude<keyof Production, 'beats'>; label: string }[] = [
  { key: 'purpose', label: '叙事目的' }, { key: 'subject', label: '主体与外形' },
  { key: 'setting', label: '场景与时间' }, { key: 'action', label: '主要动作' },
  { key: 'camera', label: '构图与运镜' }, { key: 'lighting', label: '光线与色彩' },
  { key: 'continuity', label: '连续性约束' }, { key: 'firstFrame', label: '首帧' },
  { key: 'lastFrame', label: '尾帧' }, { key: 'narration', label: '本镜旁白' },
  { key: 'sound', label: '声音设计' }, { key: 'videoPrompt', label: '视频生成提示词（英文）' },
  { key: 'negativePrompt', label: '排除项' },
];

export function isProduction(value: unknown): value is Production {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Production;
  return fields.every(({ key }) => typeof candidate[key] === 'string' && candidate[key].length <= (key === 'videoPrompt' ? 2500 : 800)) &&
    Array.isArray(candidate.beats) && candidate.beats.length >= 1 && candidate.beats.length <= 4 && candidate.beats.every((beat) =>
      beat && Number.isFinite(beat.start) && Number.isFinite(beat.end) && typeof beat.action === 'string' && beat.action.length <= 400);
}

export function ShotProduction({ shot, onChange }: {
  shot: ProductionShot & { title: string; duration: number };
  onChange?: (production: Production) => void;
}) {
  const [message, setMessage] = useState('');
  const production = shot.production;
  if (!production) return null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(production.videoPrompt); setMessage('提示词已复制'); }
    catch { setMessage('剪贴板不可用，请选中提示词复制'); }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ title: shot.title, duration: shot.duration, skills: shot.generationSkills, production }, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'frameforge-shot-prompt.json';
    link.click();
    URL.revokeObjectURL(url);
  };
  return <details className="shot-production"><summary>制作规格与视频提示词</summary>
    {shot.productionStale && <p className="media-error" role="status">草稿已修改，旁白、节拍和提示词需重新核对。</p>}
    {shot.generationSkills && <p className="generation-meta">{shot.generationSkills.map((skill) => `${skill.name} v${skill.version}`).join(' · ')}</p>}
    <div className="production-fields">{fields.map(({ key, label }) => <label key={key}>{label}{onChange ? <textarea aria-label={`${shot.title}：${label}`} value={production[key]} maxLength={key === 'videoPrompt' ? 2500 : key === 'narration' ? 500 : 800} onChange={(event) => onChange({ ...production, [key]: event.target.value })} /> : <p>{production[key] || '静默'}</p>}</label>)}</div>
    <h4>动作节拍</h4><ol className="production-beats">{production.beats.map((beat, index) => <li key={index}>{onChange ? <><label>开始秒<input aria-label={`${shot.title}：节拍 ${index + 1} 开始秒`} type="number" min={0} max={shot.duration} step={0.1} value={beat.start} onChange={(event) => onChange({ ...production, beats: production.beats.map((item, position) => position === index ? { ...item, start: Number(event.target.value) } : item) })} /></label><label>结束秒<input aria-label={`${shot.title}：节拍 ${index + 1} 结束秒`} type="number" min={0} max={shot.duration} step={0.1} value={beat.end} onChange={(event) => onChange({ ...production, beats: production.beats.map((item, position) => position === index ? { ...item, end: Number(event.target.value) } : item) })} /></label><label>动作<textarea aria-label={`${shot.title}：节拍 ${index + 1} 动作`} maxLength={400} value={beat.action} onChange={(event) => onChange({ ...production, beats: production.beats.map((item, position) => position === index ? { ...item, action: event.target.value } : item) })} /></label></> : <p>{beat.start}–{beat.end} 秒：{beat.action}</p>}</li>)}</ol>
    <div className="production-actions"><button className="button button-outline" onClick={() => void copy()}><Copy size={15} />复制视频提示词</button><button className="button button-outline" onClick={download}><Download size={15} />下载镜头规格</button><span role="status">{message}</span></div>
  </details>;
}