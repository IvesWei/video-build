import { useEffect, useState } from 'react';
import { ArrowLeft, Download, Film, RefreshCw, Upload } from 'lucide-react';
import { StudioSelect } from './StudioSelect';

export type RenderShot = { id: number; title: string; duration: number; imageId?: string; videoId?: string };
type RenderJob = {
  id: string; status: 'queued' | 'running' | 'completed' | 'failed'; progress: number;
  error?: string; url?: string; downloadUrl?: string; title?: string;
};
const renderKey = 'frameforge-render-v1';

async function apiResult(response: Response) {
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '服务请求失败');
  return result;
}

export function ImageUpload({ shot, onUploaded }: {
  shot: RenderShot; onUploaded: (imageId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const upload = async (file?: File) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      setError('请选择不超过 10 MB 的 JPG、PNG 或 WebP 图片');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await apiResult(await fetch('/api/media/images', { method: 'POST', headers: { 'Content-Type': file.type }, body: file }));
      if (typeof result.id !== 'string') throw new Error('上传未返回有效素材，请重试');
      onUploaded(result.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '上传失败');
    } finally {
      setBusy(false);
    }
  };
  return <div className="shot-upload">
    {shot.imageId && <img src={`/api/media/images/${shot.imageId}`} alt={`${shot.title}的素材`} />}
    <label className={`button button-outline upload-label ${busy ? 'upload-busy' : ''}`}><Upload size={15} />{busy ? '正在上传' : shot.imageId ? '替换照片' : '上传照片'}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} aria-label={`上传照片：${shot.title}`} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void upload(file); }} /></label>
    {error && <span className="media-error" role="alert">{error}</span>}
  </div>;
}

export function VideoRender({ title, shots, ratio, onRatio, onEdit, onBackup }: {
  title: string; shots: RenderShot[]; ratio: string; onRatio: (ratio: string) => void;
  onEdit: () => void; onBackup: () => void;
}) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [job, setJob] = useState<RenderJob | null>(null);
  const [jobId, setJobId] = useState(() => {
    try { return localStorage.getItem(renderKey) || ''; } catch { return ''; }
  });
  const [submitting, setSubmitting] = useState(false);
  const [loadingJob, setLoadingJob] = useState(!!jobId);
  const total = shots.reduce((sum, shot) => sum + shot.duration, 0);
  const missing = shots.filter((shot) => !shot.imageId && !shot.videoId);
  const validDuration = shots.every((shot) => Number.isFinite(shot.duration) && shot.duration >= 1 && shot.duration <= 60) && total <= 180;
  const validTitle = title.trim().length > 0 && title.length <= 200;
  const busy = submitting || loadingJob || job?.status === 'queued' || job?.status === 'running';
  const ready = available && validTitle && shots.length > 0 && shots.length <= 20 && missing.length === 0 && validDuration && !busy;

  useEffect(() => {
    let active = true;
    fetch('/api/media/health').then(apiResult).then((result) => {
      if (active) { setAvailable(result.available); if (!result.available) setError(result.error || '渲染引擎不可用'); }
    }).catch(() => { if (active) { setAvailable(false); setError('无法连接渲染服务，请检查后端是否启动'); } });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!jobId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/renders/${jobId}`);
        if (response.status === 404) {
          if (active) { setError('上次渲染任务已不存在，可重新提交'); setJobId(''); setLoadingJob(false); try { localStorage.removeItem(renderKey); } catch { setError('上次渲染任务已不存在，且浏览器无法清理任务记录'); } }
          return;
        }
        const result: RenderJob = await apiResult(response);
        if (!active) return;
        setJob(result);
        setLoadingJob(false);
        setError('');
        if (result.status === 'queued' || result.status === 'running') timer = setTimeout(refresh, 1500);
      } catch {
        if (active) { setError('任务状态暂时无法读取，正在重试'); timer = setTimeout(refresh, 3000); }
      }
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [jobId]);

  const render = async () => {
    if (!ready) return;
    setSubmitting(true);
    setError('');
    try {
      const result: RenderJob = await apiResult(await fetch('/api/renders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, ratio: ratio.split(' ')[0], shots: shots.map((shot) => ({ id: shot.id, title: shot.title, duration: shot.duration, ...(shot.videoId ? { videoId: shot.videoId } : { imageId: shot.imageId }) })) }),
      }));
      setJob(result);
      setJobId(result.id);
      try { localStorage.setItem(renderKey, result.id); } catch { setError('任务已提交，但此浏览器无法保存任务记录'); }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '渲染提交失败');
    } finally { setSubmitting(false); }
  };

  return <section className="stage-body render-stage">
    <div className="section-heading"><div><span className="eyebrow">真实视频合成</span><h1>把镜头素材，合成一条视频。</h1><p>{shots.length} 个镜头 · {total} 秒 · 照片与生成视频混合 · H.264 / MP4 · 无配音、无字幕</p></div></div>
    <div className="render-settings"><StudioSelect label="成片画幅" value={ratio} onValueChange={onRatio} options={['9:16 竖屏', '16:9 横屏', '1:1 方形'].map((value) => ({ value, label: value }))} /><div className="render-spec"><b>720p · 24 帧/秒</b><span>保留照片比例，不足区域以黑色填充</span></div></div>
    {!validTitle && <p className="media-error" role="alert">请在创作需求中设置 1–200 字的主题，或在高级编辑的项目设置中修改片名。</p>}
    <div className="export-checks"><p>{available === null ? '正在检查渲染引擎' : available ? '渲染引擎已连接' : '渲染引擎不可用'}</p><p>{!shots.length ? '请先添加镜头素材' : missing.length ? `${missing.length} 个镜头缺少照片或已生成视频：${missing.map((shot) => shot.title).join('、')}` : '全部镜头均有照片或已生成视频素材'}</p>{(!validDuration || shots.length > 20) && <p className="blocked">最多 20 个镜头；每镜头 1–60 秒，总时长不超过 180 秒</p>}</div>
    {error && <p className="media-error" role="alert">{error}</p>}
    {loadingJob && <p aria-live="polite">正在恢复上次渲染任务</p>}
    {job && <div className="render-result" aria-live="polite"><h2>{job.status === 'completed' ? '成片已就绪' : job.status === 'failed' ? '渲染失败' : '正在合成视频'}</h2><p>{job.title || '上次渲染'} · 本次提交时的素材与时长快照</p>{(job.status === 'queued' || job.status === 'running') && <><progress max="100" value={job.progress || 0} /><p>{job.status === 'queued' ? '等待渲染' : '合成中'} · {job.progress || 0}%</p></>}{job.status === 'failed' && <p className="media-error">{job.error || '渲染失败，请重新提交'}</p>}{job.status === 'completed' && job.url && <><video key={job.id} controls preload="metadata" src={job.url} aria-label="真实成片预览" /><a className="button button-lime" href={job.downloadUrl || `${job.url.replace(/\/video$/, '')}/download`}><Download size={16} /> 下载 MP4</a></>}</div>}
    <div className="stage-footer"><button className="text-button" onClick={onEdit}><ArrowLeft size={15} /> 返回草稿</button><button className="button button-outline" onClick={onBackup}><Download size={15} /> 项目备份</button><button className="button button-lime" disabled={!ready} onClick={() => void render()}>{job?.status === 'failed' ? <RefreshCw size={16} /> : <Film size={16} />}{busy ? '渲染中' : job?.status === 'failed' ? '重新提交渲染' : '生成 MP4'}</button></div>
    <p className="render-note">照片按镜头顺序显示；短于镜头时长的生成视频会静音并循环，导出时丢弃镜头音频。文案不会自动变成旁白或字幕；素材与成片仅保存在运行后端设备。</p>
  </section>;
}