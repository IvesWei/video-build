import { useEffect, useRef, useState } from 'react';
import { Check, Download, Film, RefreshCw, Video } from 'lucide-react';

type VideoRatio = '9:16' | '16:9' | '1:1';
type VideoRequest = {
  requestId: string;
  confirmed: true;
  shotId: number;
  title: string;
  prompt: string;
  negativePrompt: string;
  duration: number;
  ratio: VideoRatio;
};
type VideoJob = {
  id: string;
  shotId: number;
  title: string;
  prompt: string;
  negativePrompt: string;
  duration: number;
  ratio: VideoRatio;
  model: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  progress: number;
  error?: string;
  url?: string;
  downloadUrl?: string;
  createdAt: string;
};
type VideoHealth = { available: boolean; provider: string; model: string; durations: number[]; ratios: string[]; error?: string };
type Props = {
  shotId: number;
  title: string;
  description: string;
  duration: number;
  ratio: string;
  videoPrompt?: string;
  negativePrompt?: string;
  productionStale?: boolean;
  videoJobId?: string;
  onJob: (shotId: number, jobId: string | null) => void;
  onAdopt: (shotId: number, videoId: string, duration: number) => void;
};

const requestStoragePrefix = 'frameforge-video-request-v1-';
const ratios: VideoRatio[] = ['9:16', '16:9', '1:1'];

function shotRatio(value: string): string {
  return value.split(' ')[0];
}

function requestStorageKey(shotId: number): string {
  return `${requestStoragePrefix}${shotId}`;
}

function loadPendingRequest(shotId: number): VideoRequest | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(requestStorageKey(shotId)) ?? 'null') as VideoRequest | null;
    return value && value.shotId === shotId && typeof value.requestId === 'string' && value.confirmed === true ? value : null;
  } catch {
    return null;
  }
}

function resultFrom(response: Response): Promise<VideoJob> {
  return response.json().then((value: VideoJob & { error?: string }) => {
    if (!response.ok) throw Object.assign(new Error(value.error || `视频服务返回 ${response.status}`), { status: response.status });
    if (!value || typeof value.id !== 'string' || !['queued', 'running', 'completed', 'failed'].includes(value.status)) {
      throw new Error('视频服务返回了无法识别的任务状态');
    }
    return value;
  });
}

export function VideoGenerator({ shotId, title, description, duration, ratio, videoPrompt, negativePrompt, productionStale, videoJobId, onJob, onAdopt }: Props) {
  const [health, setHealth] = useState<VideoHealth | null>(null);
  const [healthError, setHealthError] = useState('');
  const [prompt, setPrompt] = useState(videoPrompt || description);
  const [exclusions, setExclusions] = useState(negativePrompt || '');
  const [selectedDuration, setSelectedDuration] = useState(duration);
  const [selectedRatio, setSelectedRatio] = useState(shotRatio(ratio));
  const [approvedKey, setApprovedKey] = useState('');
  const [job, setJob] = useState<VideoJob | null>(null);
  const [jobId, setJobId] = useState(videoJobId ?? '');
  const [pending, setPending] = useState<VideoRequest | null>(() => loadPendingRequest(shotId));
  const [posting, setPosting] = useState(false);
  const [lookingUp, setLookingUp] = useState(Boolean(videoJobId));
  const [missingTask, setMissingTask] = useState(false);
  const [message, setMessage] = useState('');
  const [lookupMessage, setLookupMessage] = useState('');
  const postController = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const controlsEdited = useRef(false);
  const settingsRestored = useRef(false);

  useEffect(() => {
    setPrompt(videoPrompt || description);
    setExclusions(negativePrompt || '');
  }, [videoPrompt, negativePrompt, description]);

  useEffect(() => {
    setJobId(videoJobId ?? '');
    setJob(null);
    setMissingTask(false);
    setLookingUp(Boolean(videoJobId));
  }, [videoJobId]);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    fetch('/api/video-generations/health', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('视频模型配置状态暂不可用');
        return response.json() as Promise<VideoHealth>;
      })
      .then((result) => {
        if (!mounted.current) return;
        setHealth(result);
        if (!result.available) setHealthError(result.error || '视频模型未配置');
        if (Array.isArray(result.durations) && result.durations.length && !result.durations.includes(selectedDuration)) {
          setSelectedDuration(result.durations.reduce((closest, current) => Math.abs(current - duration) < Math.abs(closest - duration) ? current : closest));
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && mounted.current) setHealthError(error instanceof Error ? error.message : '无法读取视频模型配置');
      });
    return () => { mounted.current = false; controller.abort(); postController.current?.abort(); };
  // The initial shot values seed the controls; health is intentionally fetched once.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentTitle = title.trim();
  const ratioValue = selectedRatio as VideoRatio;
  const supportedDurations = health?.durations?.filter((value) => Number.isFinite(value) && value > 0) ?? [];
  const supportedRatios = health?.ratios?.filter((value): value is VideoRatio => ratios.includes(value as VideoRatio)) ?? [];
  const payloadKey = JSON.stringify([currentTitle, prompt, exclusions, selectedDuration, selectedRatio, shotId]);
  const approved = approvedKey === payloadKey;
  const unresolved = Boolean(pending);
  const activeJob = job?.status === 'queued' || job?.status === 'running';
  const busy = posting || lookingUp || activeJob || (Boolean(jobId) && !job && !missingTask);
  const supported = Boolean(health?.available && supportedDurations.includes(selectedDuration) && supportedRatios.includes(ratioValue));
  const valid = currentTitle.length > 0 && currentTitle.length <= 200 && prompt.trim().length > 0 && prompt.length <= 2500 && exclusions.length <= 800;
  const canStart = supported && valid && approved && !busy && !unresolved;
  const expectedRatio = shotRatio(ratio);
  const candidateMatches = Boolean(job && job.status === 'completed' && job.shotId === shotId && job.title === currentTitle && job.prompt === prompt.trim() && job.negativePrompt === exclusions.trim() && job.duration === selectedDuration && job.ratio === selectedRatio && selectedRatio === expectedRatio);
  const downloadUrl = job?.downloadUrl || (job ? `/api/video-generations/${job.id}/download` : '');
  const candidateUrl = job?.url || (job?.status === 'completed' ? `/api/video-generations/${job.id}/video` : '');

  const setPromptValue = (value: string) => { controlsEdited.current = true; setPrompt(value); setApprovedKey(''); };
  const setExclusionsValue = (value: string) => { controlsEdited.current = true; setExclusions(value); setApprovedKey(''); };
  const changeDuration = (value: number) => { controlsEdited.current = true; setSelectedDuration(value); setApprovedKey(''); };
  const changeRatio = (value: string) => { controlsEdited.current = true; setSelectedRatio(value); setApprovedKey(''); };

  const submit = async () => {
    if (posting || busy || !health?.available) return;
    const request: VideoRequest = pending ?? {
      requestId: crypto.randomUUID(), confirmed: true, shotId, title: currentTitle,
      prompt, negativePrompt: exclusions, duration: selectedDuration, ratio: ratioValue,
    };
    if (!pending && !canStart) return;
    if (!pending) {
      try { window.localStorage.setItem(requestStorageKey(shotId), JSON.stringify(request)); }
      catch { setMessage('无法安全保存请求编号，已取消提交。请先启用浏览器本地存储。'); return; }
      setPending(request);
      setApprovedKey('');
    }
    setPosting(true);
    setMessage(pending ? '正在以原请求编号安全重试，不会创建新的请求编号。' : '正在提交文字生成视频请求…');
    const controller = new AbortController();
    postController.current = controller;
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 35_000);
    try {
      const response = await fetch('/api/video-generations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request), signal: controller.signal,
      });
      const result = await resultFrom(response);
      if (result.shotId !== shotId || typeof result.id !== 'string') throw new Error('任务响应与当前镜头不匹配；请保留请求编号并安全重试');
      if (!mounted.current) return;
      setJob(result);
      setJobId(result.id);
      onJob(shotId, result.id);
      setPending(null);
      window.localStorage.removeItem(requestStorageKey(shotId));
      setLookingUp(result.status === 'queued' || result.status === 'running');
      setMessage(result.status === 'failed' ? result.error || '视频生成失败。再次生成需要重新确认费用。' : '任务已提交；生成结果需手动采用。');
      if (result.status === 'failed') setApprovedKey('');
    } catch (error) {
      if (!mounted.current) return;
      const status = (error as Error & { status?: number }).status;
      if (status && status < 500) {
        setPending(null);
        window.localStorage.removeItem(requestStorageKey(shotId));
        setMessage(error instanceof Error ? error.message : '视频生成请求被拒绝；重新生成需重新确认费用。');
      } else {
        setMessage(timedOut ? '提交超时，任务是否已创建未知。保留同一请求编号；请使用安全重试确认状态。' : '网络结果不确定，任务可能已创建。已保留同一请求编号，请安全重试确认状态。');
      }
    } finally {
      window.clearTimeout(timeout);
      if (mounted.current) setPosting(false);
      postController.current = null;
    }
  };

  useEffect(() => {
    if (!jobId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | null = null;
    let failures = 0;
    const poll = async () => {
      controller = new AbortController();
      try {
        const response = await fetch(`/api/video-generations/${encodeURIComponent(jobId)}`, { signal: controller.signal });
        if (response.status === 404) {
          if (!active) return;
          setMissingTask(true);
          setLookingUp(false);
          setLookupMessage('已保存的任务不存在。清除失效记录后，才能重新生成。');
          return;
        }
        const result = await resultFrom(response);
        if (!active) return;
        if (result.id !== jobId || result.shotId !== shotId) throw new Error('任务数据与镜头不匹配');
        if (!settingsRestored.current && !controlsEdited.current) {
          setSelectedDuration(result.duration);
          setSelectedRatio(result.ratio);
          settingsRestored.current = true;
        }
        setJob(result);
        failures = 0;
        setLookupMessage('');
        setLookingUp(result.status === 'queued' || result.status === 'running');
        if (result.status === 'failed') setApprovedKey('');
        if (result.status === 'queued' || result.status === 'running') timer = setTimeout(poll, 2000);
      } catch (error) {
        if (!active || controller?.signal.aborted) return;
        failures += 1;
        setLookingUp(true);
        setLookupMessage(error instanceof Error ? `${error.message}；稍后重试读取状态` : '暂时无法读取任务状态；稍后重试');
        timer = setTimeout(poll, Math.min(2000 * (2 ** Math.min(failures - 1, 3)), 12_000));
      }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); controller?.abort(); };
  }, [jobId, shotId]);

  const resetMissingTask = () => {
    onJob(shotId, null);
    setJobId(''); setJob(null); setMissingTask(false); setLookingUp(false); setLookupMessage('');
  };

  const progress = Math.max(0, Math.min(100, job?.progress ?? 0));

  return <section className="video-generator" aria-label={`文字生成视频：${title}`}>
    <div className="video-generator-heading"><div><h3><Video size={16} /> 文字生成视频</h3><span>{health?.available ? `${health.provider || '已检测到配置'} · ${health.model}` : '视频模型未配置'}</span></div><span className={`video-config-state ${health?.available ? 'configured' : ''}`}>{health?.available ? '配置已检测，尚未远端验证' : health ? '不可用' : healthError ? '配置未检测到' : '检查配置…'}</span></div>
    <p className="video-generator-note">仅文字生成视频，不使用此镜头照片作为生成输入。{healthError && !health?.available ? ` ${healthError}` : ''}</p>
    <label className="video-generator-field">视频提示词<textarea value={prompt} maxLength={2500} onChange={(event) => setPromptValue(event.target.value)} /></label>
    <label className="video-generator-field">排除内容<textarea value={exclusions} maxLength={800} onChange={(event) => setExclusionsValue(event.target.value)} placeholder="选填" /></label>
    <div className="video-generator-options">
      <label>生成时长<select value={supportedDurations.includes(selectedDuration) ? selectedDuration : ''} onChange={(event) => changeDuration(Number(event.target.value))} disabled={!supportedDurations.length}><option value="" disabled>选择时长</option>{supportedDurations.map((value) => <option key={value} value={value}>{value} 秒</option>)}</select></label>
      <label>画幅<select value={supportedRatios.includes(ratioValue) ? selectedRatio : ''} onChange={(event) => changeRatio(event.target.value)} disabled={!supportedRatios.length}><option value="" disabled>选择画幅</option>{supportedRatios.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      {health?.available && <span className="video-model-label">模型：{health.model}</span>}
    </div>
    {health?.available && !supportedRatios.includes(expectedRatio as VideoRatio) && <p className="video-generator-warning">当前项目画幅 {expectedRatio} 不受支持；请选择可用画幅。不同画幅的结果不能采用到当前项目。</p>}
    {expectedRatio !== selectedRatio && <p className="video-generator-warning">当前项目画幅为 {expectedRatio}；生成结果采用 {selectedRatio || '未选择'}，不匹配时不能采用。</p>}
    {productionStale && <p className="video-generator-warning">镜头制作规格已过期；请先重新核对提示词与分镜，再采用生成结果。</p>}
    {!valid && <p className="media-error" role="alert">请填写有效片名和视频提示词；提示词最多 2500 字，排除内容最多 800 字。</p>}
    {!pending && <label className="video-approval"><input type="checkbox" checked={approved} onChange={(event) => setApprovedKey(event.target.checked ? payloadKey : '')} />我已确认此生成请求可能产生费用</label>}
    {pending && <p className="video-generator-warning" role="status">此镜头有一个结果未确认的请求。安全重试会原样使用原提示词、片名、时长、画幅和请求编号；不能开始另一项生成。</p>}
    {message && <p className="video-generator-message" role="status">{message}</p>}
    {lookupMessage && <p className="video-generator-message" role="status">{lookupMessage}</p>}
    {missingTask && <button className="button button-outline" onClick={resetMissingTask}><RefreshCw size={15} />清除失效任务记录</button>}
    {job && <div className="video-generator-result" aria-live="polite">
      <div className="video-result-meta"><b>{job.status === 'completed' ? '生成结果待采用' : job.status === 'failed' ? '生成失败' : job.status === 'queued' ? '排队中' : '生成中'}</b><span>{job.status} · {job.progress}%</span></div>
      {(job.status === 'queued' || job.status === 'running') && <progress max="100" value={progress} />}
      {job.status === 'failed' && <p className="media-error">{job.error || '生成失败。再次生成前需要重新确认费用。'}</p>}
      {job.status === 'completed' && <>
        {candidateUrl && <video controls preload="metadata" src={candidateUrl} aria-label={`${job.title} AI 视频预览`} />}
        <div className="video-result-actions"><a className="button button-outline" href={downloadUrl}><Download size={15} />下载 MP4</a><button className="button button-lime" disabled={!candidateMatches} title={candidateMatches ? '采用此视频作为镜头素材' : '生成任务输入与当前镜头不一致，不能采用'} onClick={() => onAdopt(shotId, job.id, job.duration)}><Check size={15} />采用此视频</button></div>
        {!candidateMatches && <p className="video-generator-warning">生成结果与当前镜头标题、提示词、时长或项目画幅不一致；为避免误用，采用操作已停用。</p>}
        {!candidateMatches && <button className="button button-outline" onClick={() => { setPromptValue(job.prompt); setExclusionsValue(job.negativePrompt || ''); changeDuration(job.duration); changeRatio(job.ratio); }}><RefreshCw size={15} />载入此任务提示词与参数</button>}
      </>}
    </div>}
    <button className="button button-outline video-generate-button" disabled={pending ? posting || busy || !health?.available : !canStart} onClick={() => void submit()}>
      {posting ? <><RefreshCw size={15} />提交中…</> : pending ? <><RefreshCw size={15} />同一请求安全重试</> : <><Film size={15} />{job?.status === 'failed' ? '重新生成' : '生成视频'}</>}
    </button>
  </section>;
}