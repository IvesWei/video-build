import { useEffect, useState } from 'react';
import { Check, RefreshCw, Sparkles, Undo2, X } from 'lucide-react';
import type { Brief } from './CreatorViews';
import { ShotProduction, isProduction, type ProductionShot, type SkillVersion } from './ShotProduction';

type DraftShot = ProductionShot & {
  id: number; title: string; description: string; duration: number; framing: string;
  status: 'ready' | 'draft' | 'queued'; tone: string; imageId?: string;
};
type DraftContent = { script: string; shots: DraftShot[] };
type Candidate = { content: DraftContent; baseline: string; model: string; skills: SkillVersion[] };

export function ScriptGenerator({ topic, brief, script, shots, ratio, visualStyle, onApply }: {
  topic: string; brief: Brief; script: string; shots: DraftShot[];
  onApply: (content: DraftContent) => void;
  ratio: string; visualStyle: string;
}) {
  const [health, setHealth] = useState<{ available: boolean; model?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [undo, setUndo] = useState<{ content: DraftContent; baseline: string } | null>(null);
  const baseline = JSON.stringify({ topic, brief, script, shots, ratio, visualStyle });
  const hasContent = !!script.trim() || shots.length > 0;
  const validInput = !!topic.trim() && topic.trim().length <= 200 && Number.isInteger(brief.duration) && brief.duration >= 3 && brief.duration <= 180;

  const checkHealth = async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/scripts/health', { signal });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!signal?.aborted) { setHealth(result); setError(''); }
    } catch {
      if (!signal?.aborted) { setHealth(null); setError('无法连接剧本服务，请检查后端是否启动'); }
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void checkHealth(controller.signal);
    return () => controller.abort();
  }, []);

  const generate = async () => {
    if (busy || !health?.available || !validInput) return;
    setBusy(true);
    setError('');
    setCandidate(null);
    setConfirmed(false);
    try {
      const response = await fetch('/api/scripts/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: topic, brief: { ...brief, idea: brief.idea.trim() || topic }, aspectRatio: ratio.split(' ')[0], visualStyle }),
        signal: AbortSignal.timeout(180000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '剧本生成失败');
      if (result.source !== 'model' || typeof result.draft?.script !== 'string' || !Array.isArray(result.draft?.shots) || !result.draft.shots.length) throw new Error('剧本返回格式无效，请重试');
      if (!result.draft.shots.every((shot: DraftShot) => isProduction(shot.production)) || !Array.isArray(result.skills) || !result.skills.length) throw new Error('生成结果缺少专业制作规格或技能版本，请重试');
      const tones = ['shot-orange', 'shot-blue', 'shot-green', 'shot-pink', 'shot-lilac'];
      const firstId = Date.now();
      const content: DraftContent = { script: result.draft.script, shots: result.draft.shots.map((shot: Omit<DraftShot, 'id' | 'tone' | 'status'>, index: number) => ({ title: shot.title, description: shot.description, duration: shot.duration, framing: shot.framing, production: shot.production, generationSkills: result.skills, id: firstId + index, tone: tones[index % tones.length], status: 'draft' })) };
      setCandidate({ content, baseline, model: result.model, skills: result.skills });
    } catch (failure) {
      setError(failure instanceof Error && failure.name !== 'TimeoutError' && failure.message !== 'Failed to fetch' ? failure.message : '剧本请求超时或无法连接，请重试');
    } finally { setBusy(false); }
  };

  const apply = () => {
    if (!candidate || candidate.baseline !== baseline || (hasContent && !confirmed)) return;
    setUndo({ content: { script, shots }, baseline: JSON.stringify({ topic, brief, ...candidate.content, ratio, visualStyle }) });
    onApply(candidate.content);
    setCandidate(null);
    setConfirmed(false);
  };

  return <section className="script-generator" aria-label="AI 剧本与分镜">
    <div className="generation-toolbar"><h2>AI 剧本与分镜</h2><button className="button button-outline" disabled={busy || !health?.available || !validInput} onClick={() => void generate()}><Sparkles size={16} />{busy ? '正在生成' : '生成剧本与分镜'}</button></div>
    {health && !health.available && <p className="media-error">未配置文本模型，请在后端配置 OPENAI_API_KEY、OPENAI_BASE_URL 和 OPENAI_MODEL 后重启服务。</p>}
    {(!health || !health.available) && <button className="text-button" disabled={busy} onClick={() => void checkHealth()}><RefreshCw size={15} />重新检查服务</button>}
    {!validInput && <p className="media-error">主题需为 1–200 字，目标时长需为 3–180 秒的整数。</p>}
    {busy && <p role="status">正在编写 {brief.duration} 秒剧本与镜头计划</p>}
    {error && <p className="media-error" role="alert">{error}</p>}
    {candidate && <div className="generation-preview">
      <div className="generation-toolbar"><h3>生成结果预览</h3><button className="icon-button bordered" aria-label="放弃生成结果" title="放弃生成结果" onClick={() => setCandidate(null)}><X size={16} /></button></div>
      <p className="generation-meta">模型：{candidate.model} · {candidate.content.shots.length} 个镜头 · {candidate.content.shots.reduce((sum, shot) => sum + shot.duration, 0)} 秒</p>
      <p className="generation-meta">{candidate.skills.map((skill) => `${skill.name} v${skill.version}`).join(' · ')}</p>
      <p className="generated-script">{candidate.content.script}</p>
      <ol className="generated-shots">{candidate.content.shots.map((shot) => <li key={shot.id}><h4>{shot.title}<span>{shot.duration} 秒 · {shot.framing}</span></h4><p>{shot.description}</p><ShotProduction shot={shot} /></li>)}</ol>
      {candidate.baseline !== baseline ? <p className="media-error" role="alert">主题、需求或草稿已经改变，请重新生成。</p> : hasContent && <label className="generation-confirm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />替换现有文案与全部镜头，解除原镜头照片关联</label>}
      <button className="button button-lime" disabled={candidate.baseline !== baseline || (hasContent && !confirmed)} onClick={apply}><Check size={16} />{hasContent ? '确认替换草稿' : '采用生成结果'}</button>
    </div>}
    {undo && <div className="generation-undo"><span>生成结果已采用</span><button className="text-button" disabled={undo.baseline !== baseline} onClick={() => { if (undo.baseline === baseline) { onApply(undo.content); setUndo(null); } }}><Undo2 size={15} />撤销本次替换</button>{undo.baseline !== baseline && <span>草稿已修改，撤销已停用</span>}</div>}
  </section>;
}