'use client';
import { useEffect, useState, useCallback } from 'react';
import { Button, Input, Card, CardBody, Chip, Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Spinner } from '@heroui/react';
import { api } from '../api-client.js';
import { fileUrl, dialogueSpeakers, statusColor } from './shared';
import { nameMatches } from '../../lib/shared/index.js';
import { useToast } from '../toast';
import ShotMaterialPicker from './ShotMaterialPicker';
import LoadingOverlay from './LoadingOverlay';

const MATERIAL_FIELD = { character: 'character_ids', scene: 'scene_ids', prop: 'prop_ids', costume: 'costume_ids', age: 'age_ids', audio: 'audio_ids' };

// ============ 分镜审查 ============
export default function ShotsTab({ projectId, chapter: chapterProp = '', running = false, jobs = [], onRefresh }) {
  const toast = useToast();
  const [shots, setShots] = useState([]);
  const [assets, setAssets] = useState([]);
  const [project, setProject] = useState(null);
  const [preview, setPreview] = useState(null);
  // 放大预览时同步编辑分镜图提示词；previewBusy 用于禁用保存/更新按钮
  const [previewPrompt, setPreviewPrompt] = useState('');
  const [previewBusy, setPreviewBusy] = useState('');
  const [feedback, setFeedback] = useState({});
  const [zipping, setZipping] = useState(false);
  // 有反馈=需要 LLM：弹窗问「LLM 改写后是否还要渲染视频」
  const [ask, setAsk] = useState(null);
  const [loading, setLoading] = useState(true);
  const [materialPicker, setMaterialPicker] = useState(null);
  // 正在编辑视频提示词的分镜：{ shotId, value }；null 表示未进入编辑态
  const [editPrompt, setEditPrompt] = useState(null);
  // 正在编辑时长的分镜：{ shotId, value }；null 表示未进入编辑态
  const [editDuration, setEditDuration] = useState(null);
  // 导出/打包等耗时操作进行中：显示全屏加载层提示等待并阻断重复点击，操作结束后自动消失
  const [busy, setBusy] = useState(null);
  const load = useCallback(() => {
    return Promise.all([
      api.get('/api/projects/' + projectId + '/shots').then(setShots).catch((e) => toast.error(e.message)),
      api.get('/api/projects/' + projectId + '/assets').then(setAssets).catch((e) => toast.error(e.message)),
      api.get('/api/projects/' + projectId).then(setProject).catch(() => {}),
    ]);
  }, [projectId]);
  // 生成期间定时拉取，实时反映每个分镜的生成结果（Agent 逐镜写库，没有逐镜的 WS 事件）
  useEffect(() => {
    setLoading(true);
    load().finally(() => setLoading(false));
    if (!running) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [running, load]);
  const shown = chapterProp ? shots.filter((s) => (s.chapter || '默认') === chapterProp) : shots;
  const doneShots = shown.filter((s) => s.video_path && s.status === 'done');

  const byId = (id) => assets.find((a) => a.id === id);
  // 该分镜是否有正在执行/排队的任务（按 job.checkpoint.subject 关联），用于按钮显示与禁用
  const activeJobFor = (subject) => jobs.find((j) => (j.status === 'running' || j.status === 'queued') && j.checkpoint && j.checkpoint.subject === subject);
  const activeGridJob = (shotId) => jobs.find((j) => (j.status === 'running' || j.status === 'queued') && j.checkpoint && j.checkpoint.subject === 'shot-grid:' + shotId);
  const asArr = (v) => Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? (() => { try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; } })() : []);
  const charsOf = (s) => asArr(s.character_ids).map(byId).filter(Boolean);
  const scenesOf = (s) => asArr(s.scene_ids).map(byId).filter(Boolean);
  const propsOf = (s) => asArr(s.prop_ids).map(byId).filter(Boolean);
  const costumesOf = (s) => asArr(s.costume_ids).map(byId).filter(Boolean);
  const agesOf = (s) => asArr(s.age_ids).map(byId).filter(Boolean);
  const audiosOf = (s) => asArr(s.audio_ids).map(byId).filter(Boolean);
  // 白模分镜参考功能已停用（失败方案）：不读取旧绑定，也不再展示分镜提示词编辑区。
  const gridsOf = () => [];
  const previewShot = null;
  const previewDirty = !!previewShot && previewPrompt !== (preview?.prompt || '');
  const gridName = (label) => {
    const [c, r] = String(label || '').split('x').map(Number);
    const n = (c || 0) * (r || 0);
    return ({ 1: '单格', 2: '两宫格', 3: '三宫格', 4: '四宫格', 6: '六宫格', 9: '九宫格' })[n] || (label ? label + '宫格' : '分镜参考图');
  };
  // 与后端 refs.js 的顺序保持一致：人物/场景/道具图 → 音频参考 → 分镜宫格。
  const gridRefIndex = (s) => {
    const chars = charsOf(s), scenes = scenesOf(s), props = propsOf(s);
    let n = chars.filter((a) => a.image_path).length + scenes.filter((a) => a.image_path).length + props.filter((a) => a.image_path).length;
    const speakers = dialogueSpeakers(s.dialogue);
    for (const c of chars) {
      if (!c.voice_ref || !speakers.some((sp) => nameMatches(sp, c.name))) continue;
      n += String(c.voice_ref).split(/[\n,;，；]+/).filter(Boolean).length;
    }
    for (const a of audiosOf(s)) if (a.audio_path || a.voice_ref) n++;
    return n + 1;
  };
  // 单分镜多候选视频：优先用后端返回的 videos 列表，兼容存量老数据（无 shot_videos 但有 video_path）
  const candidatesOf = (s) => (s.videos && s.videos.length ? s.videos : (s.video_path ? [{ id: '__legacy__', video_path: s.video_path, selected: true, idx: 0, seed: s.seed }] : []));
  const selectedOf = (s) => { const cs = candidatesOf(s); return cs.find((v) => v.selected) || cs[0] || null; };

  // 分镜图任务完成后视频提示词会被后端补上「@__MINIMAX_H3_REF_N__ 是…分镜参考图…」，
  // 任务在跑时定时刷新，用户不用手动重载就能看到。
  useEffect(() => {
    const active = jobs.some((j) => (j.status === 'running' || j.status === 'queued') && j.type === 'storyboard-grid');
    if (!active) return;
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, [jobs, load]);

  function RefThumb({ a, onReplace, onRemove }) {
    return (
      <div style={{ textAlign: 'center', width: 88 }}>
        {a.image_path
          ? <img className="thumb" src={fileUrl(projectId, a.image_path)} onClick={() => openPreview(a)} style={{ width: 64, height: 64, objectFit: 'cover', cursor: 'zoom-in' }} title="点击预览" />
          : <div className="thumb" style={{ width: 64, height: 64, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto', aspectRatio: '1 / 1' }}>{a.category}</div>}
        <div className="muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>{a.name}</div>
        {(onReplace || onRemove) && (
          <div className="row" style={{ justifyContent: 'center', gap: 4, marginTop: 2 }}>
            {onReplace && <Button size="sm" variant="light" className="h-6 min-w-0 px-1.5 text-[10px]" onPress={onReplace}>替换</Button>}
            {onRemove && <Button size="sm" variant="light" className="h-6 min-w-0 px-1.5 text-[10px]" onPress={onRemove}>×</Button>}
          </div>
        )}
      </div>
    );
  }

  async function regen(shotId, render = true, append = false) {
    const fb = (feedback[shotId] || '').trim();
    setBusy(append ? '正在提交生成候选…' : '正在提交重新生成…');
    try {
      await api.post('/api/projects/' + projectId + '/shots/' + shotId + '/regenerate', { feedback: fb || undefined, render, append });
      toast.success(append ? '已提交生成候选' : (render ? '已提交重生成' : '已提交：仅 LLM 改写提示词，不渲染视频'));
      if (fb) setFeedback((f) => ({ ...f, [shotId]: '' })); // 反馈已被消费，清空以免下次又带上
      load();
      onRefresh && onRefresh();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(null); }
  }
  // 左侧反馈框有值 → 需要 LLM，弹窗确认；留空 → 直接生成候选（追加，保留旧候选）
  function onAddCandidate(shotId) {
    if ((feedback[shotId] || '').trim()) setAsk(shotId);
    else regen(shotId, true, true);
  }
  // 只打磨提示词，不渲染视频：强制走 h3-director-polish 的编剧/灯光/摄影/导演多轮流程
  async function polishPrompt(shotId) {
    const fb = (feedback[shotId] || '').trim();
    const instruction = fb || '按 h3-director-polish 的导演组多轮流程打磨这条视频提示词：保持参考编号、时间轴、台词和动作事实不变，补足微表情、光影和可执行的镜头语言。';
    setBusy('正在多轮打磨提示词…');
    try {
      await api.post('/api/projects/' + projectId + '/shots/' + shotId + '/regenerate', {
        feedback: instruction, render: false, append: true,
      });
      toast.success('已提交提示词打磨（不渲染视频）');
      if (fb) setFeedback((f) => ({ ...f, [shotId]: '' }));
      load();
      onRefresh && onRefresh();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(null); }
  }
  async function exportChapter() {
    setBusy('正在导出本章成片…');
    try {
      const r = await api.post('/api/projects/' + projectId + '/export', { chapter: chapterProp });
      const url = fileUrl(projectId, r.export_path);
      const a = document.createElement('a');
      a.href = url;
      a.download = (r.export_path || '').split('/').pop() || 'chapter.mp4';
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast.success('导出成功，已开始下载。成片可到「🎞 成片」页预览和下载。');
      onRefresh();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(null); }
  }
  async function zipShots() {
    setZipping(true);
    setBusy('正在打包视频片段…');
    try {
      const url = '/api/projects/' + projectId + '/shots/zip' + (chapterProp ? '?chapter=' + encodeURIComponent(chapterProp) : '');
      const res = await fetch(url);
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || ('HTTP ' + res.status));
      }
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') || '';
      let name = '视频片段.zip';
      const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
      const plain = /filename="?([^";]+)"?/i.exec(cd);
      if (star) name = decodeURIComponent(star[1]);
      else if (plain) name = plain[1];
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) { toast.error('打包失败：' + e.message); }
    finally { setZipping(false); setBusy(null); }
  }

  function openMaterial(shotId, category, mode, replaceAssetId) {
    setMaterialPicker({ shotId, category, mode, replaceAssetId });
  }
  async function applyMaterial(assetId) {
    const p = materialPicker; if (!p) return;
    const shot = shots.find((s) => s.id === p.shotId);
    const field = MATERIAL_FIELD[p.category];
    if (!shot || !field) return;
    const cur = asArr(shot[field]);
    let next;
    if (p.mode === 'replace' && p.replaceAssetId) next = cur.map((id) => (id === p.replaceAssetId ? assetId : id));
    else next = cur.includes(assetId) ? cur : [...cur, assetId];
    setMaterialPicker(null);
    setBusy('正在更新素材…');
    try {
      await api.patch('/api/projects/' + projectId + '/shots/' + p.shotId, { [field]: next });
      toast.success('素材已更新');
      load();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(null); }
  }
  async function removeMaterial(shotId, category, assetId) {
    const shot = shots.find((s) => s.id === shotId);
    const field = MATERIAL_FIELD[category];
    if (!shot || !field) return;
    const next = asArr(shot[field]).filter((id) => id !== assetId);
    setBusy('正在移除素材…');
    try {
      await api.patch('/api/projects/' + projectId + '/shots/' + shotId, { [field]: next });
      toast.success('素材已移除');
      load();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(null); }
  }
  async function generateGrid(shot) {
    setBusy('正在提交分镜图生成…');
    try {
      await api.post('/api/projects/' + projectId + '/shots/' + shot.id + '/storyboard-grid');
      load();
      onRefresh && onRefresh();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(null); }
  }
  async function removeGrid(shot) {
    if (!(await toast.confirm('删除分镜图及其生图提示词？删除后需要重新生成。', { danger: true }))) return;
    setBusy('正在删除分镜图…');
    try {
      await api.del('/api/projects/' + projectId + '/shots/' + shot.id + '/storyboard-grid');
      load();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(null); }
  }
  // 勾选某个候选视频作为「导出用」：写回 shots.video_path，后续导出成片/打包均取用选中项
  async function selectVideo(shotId, videoId) {
    setBusy('正在设置导出视频…');
    try {
      await api.post('/api/projects/' + projectId + '/shots/' + shotId + '/videos/' + videoId + '/select');
      toast.success('已设为导出视频');
      load();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(null); }
  }
  // 保存手动修改后的视频提示词；regenerate=true 时保存后直接用该提示词追加生成候选（不经 LLM 改写）
  async function savePrompt(shotId, value, regenerate) {
    setBusy(regenerate ? '正在保存提示词并生成候选…' : '正在保存提示词…');
    try {
      await api.patch('/api/projects/' + projectId + '/shots/' + shotId, { video_prompt: value });
      toast.success('提示词已保存');
      setEditPrompt(null);
      if (regenerate) {
        await api.post('/api/projects/' + projectId + '/shots/' + shotId + '/regenerate', { render: true, append: true });
        toast.success('已提交生成候选');
        onRefresh && onRefresh();
      }
      load();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(null); }
  }
  // 保存手动修改后的分镜时长（秒，1~15）
  async function saveDuration(shotId, value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 1 || n > 15) {
      toast.error('时长必须在 1~15 秒之间');
      return;
    }
    setBusy('正在保存时长…');
    try {
      await api.patch('/api/projects/' + projectId + '/shots/' + shotId, { duration: n });
      toast.success('时长已保存');
      setEditDuration(null);
      load();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(null); }
  }

  // 打开放大预览：分镜图会把当前提示词带进弹窗，其它素材只做看图
  function openPreview(a) {
    setPreview(a);
    setPreviewPrompt(a?.prompt || '');
    setPreviewBusy('');
  }

  // 保存分镜提示词；syncVideo=true 时同时把这段提示词同步进该分镜的视频提示词
  async function savePreviewPrompt(syncVideo) {
    if (!preview || !previewShot) return;
    const prompt = previewPrompt.trim();
    setPreviewBusy(syncVideo ? 'sync' : 'save');
    try {
      await api.patch('/api/projects/' + projectId + '/assets/' + preview.id, { prompt });
      if (syncVideo) {
        await api.post('/api/projects/' + projectId + '/shots/' + previewShot.id + '/sync-grid-prompt', { prompt });
      }
      setPreview((p) => (p ? { ...p, prompt } : p));
      toast.success(syncVideo ? '已保存并更新视频提示词' : '分镜提示词已保存');
      load();
      onRefresh && onRefresh();
    } catch (e) { toast.error(e.message); }
    finally { setPreviewBusy(''); }
  }

  if (loading) {
    return (
      <Card>
        <CardBody className="flex-row items-center justify-center gap-2.5 py-10">
          <Spinner size="sm" />
          <span className="muted">分镜数据加载中…</span>
        </CardBody>
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="row justify-between">
        <h2 className="text-lg font-semibold m-0">分镜审查（{chapterProp ? chapterProp + ' · ' : ''}共 {shown.length} 镜）</h2>
        <div className="row" style={{ gap: 8 }}>
          <Button size="sm" color="primary" isDisabled={!shown.length} onPress={exportChapter}>导出本章成片</Button>
          <Button size="sm" variant="flat" isDisabled={!doneShots.length || zipping} onPress={zipShots}>{zipping ? '打包中…' : '📦 打包下载片段'}</Button>
        </div>
      </div>
      {shown.map((s) => {
<<<<<<< HEAD
        const chars = charsOf(s), scenes = scenesOf(s), props = propsOf(s), costumes = costumesOf(s), ages = agesOf(s), audios = audiosOf(s), grids = gridsOf(s);
=======
        const chars = charsOf(s), scenes = scenesOf(s), props = propsOf(s), costumes = costumesOf(s), ages = agesOf(s), audios = audiosOf(s);
        // 同一角色只显示一张图：挂了服装/年龄变体时变体图就是实际提交给模型的参考图
        //（后端 assembleShotReferences：服装 > 年龄 > 角色原图），不再重复显示角色原图。
        const costumeCharIds = new Set(costumes.map((a) => a.parent_id).filter(Boolean));
        const ageCharIds = new Set(ages.map((a) => a.parent_id).filter(Boolean));
        const shownChars = chars.filter((c) => !costumeCharIds.has(c.id) && !ageCharIds.has(c.id));
        const shownAges = ages.filter((a) => !costumeCharIds.has(a.parent_id));
>>>>>>> origin/main
        // 语音参考只显示「有台词」角色（与后端 assembleShotReferences 一致，同走 nameMatches：
        // 名字用规范化后精确相等，避免「明」被对白里的「小明」误判成说话人）
        const speakers = dialogueSpeakers(s.dialogue);
        const speakingChars = chars.filter((c) => speakers.some((sp) => nameMatches(sp, c.name)));
        const voices = speakingChars.filter((c) => c.voice_ref).map((c) => ({ name: c.name, voice_ref: c.voice_ref }));
        const allRefs = [...chars, ...scenes, ...props, ...costumes, ...ages, ...grids];
        const resoLabel = (s.resolution || project?.video_resolution) === 'custom' && project
          ? 'custom ' + (project.video_width || '?') + '×' + (project.video_height || '?')
          : (s.resolution || project?.video_resolution || '480P');
        return (
          <Card key={s.id}>
            <CardBody className="gap-2">
              <div className="row justify-between">
                <b>分镜 {s.idx}{s.chapter ? ' · ' + s.chapter : ''} · {s.scene_name || '未命名'}</b>
                <Chip size="sm" variant="flat" color={statusColor(s.status)}>{s.status}</Chip>
              </div>
              <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="muted">
                  时长 {editDuration && editDuration.shotId === s.id ? (
                    <input
                      type="number"
                      min={1}
                      max={15}
                      step={0.5}
                      value={editDuration.value}
                      onChange={(e) => setEditDuration({ shotId: s.id, value: e.target.value })}
                      style={{ width: 56, display: 'inline-block' }}
                    />
                  ) : (s.duration ?? 5)}s
                  · 分辨率 {resoLabel} · 比例 {s.aspect_ratio || project?.video_aspect_ratio || '16:9'} · seed {s.seed || '-'}
                </span>
                {!running && !editDuration && (
                  <Button size="sm" variant="light" className="h-6 min-w-0 px-1.5 text-[10px]" onPress={() => setEditDuration({ shotId: s.id, value: String(s.duration ?? 5) })}>编辑时长</Button>
                )}
                {editDuration && editDuration.shotId === s.id && (
                  <>
                    <Button size="sm" color="primary" className="h-6 min-w-0 px-1.5 text-[10px]" onPress={() => saveDuration(s.id, editDuration.value)}>保存</Button>
                    <Button size="sm" variant="light" className="h-6 min-w-0 px-1.5 text-[10px]" onPress={() => setEditDuration(null)}>取消</Button>
                  </>
                )}
              </div>

              <div style={{ marginTop: 8 }}>
                <div className="row justify-between" style={{ alignItems: 'center', marginBottom: 4 }}>
                  <div className="muted">参考素材（角色 / 场景 / 道具 / 服装 / 年龄 / 语音〔仅台词角色〕/ 音频）</div>
                  {!running && (
                    <div className="row" style={{ gap: 4 }}>
                      {/* 白模分镜参考功能已停用（失败方案），不再提供入口 */}
                      {false && !grids.length && (
                        <Button
                          size="sm" color="secondary" variant="flat"
                          isDisabled={!!activeGridJob(s.id) || busy != null}
                          onPress={() => generateGrid(s)}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <span>{activeGridJob(s.id) ? '分镜图生成中…' : '＋分镜图'}</span>
                            <span style={{ fontSize: 9, lineHeight: 1, padding: '2px 4px', borderRadius: 4, background: '#f5a524', color: '#1a1a1a', fontWeight: 700, letterSpacing: 0.3 }}>BETA</span>
                          </span>
                        </Button>
                      )}
                      <Button size="sm" variant="flat" onPress={() => openMaterial(s.id, 'character', 'add')}>＋角色</Button>
                      <Button size="sm" variant="flat" onPress={() => openMaterial(s.id, 'scene', 'add')}>＋场景</Button>
                      <Button size="sm" variant="flat" onPress={() => openMaterial(s.id, 'prop', 'add')}>＋道具</Button>
                      <Button size="sm" variant="flat" onPress={() => openMaterial(s.id, 'costume', 'add')}>＋服装</Button>
                      <Button size="sm" variant="flat" onPress={() => openMaterial(s.id, 'age', 'add')}>＋年龄</Button>
                      <Button size="sm" variant="flat" onPress={() => openMaterial(s.id, 'audio', 'add')}>＋音频</Button>
                    </div>
                  )}
                </div>
                {allRefs.length || voices.length || audios.length ? (
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                    {shownChars.map((a) => <RefThumb key={a.id} a={a} onReplace={!running ? () => openMaterial(s.id, 'character', 'replace', a.id) : null} onRemove={!running ? () => removeMaterial(s.id, 'character', a.id) : null} />)}
                    {scenes.map((a) => <RefThumb key={a.id} a={a} onReplace={!running ? () => openMaterial(s.id, 'scene', 'replace', a.id) : null} onRemove={!running ? () => removeMaterial(s.id, 'scene', a.id) : null} />)}
                    {props.map((a) => <RefThumb key={a.id} a={a} onReplace={!running ? () => openMaterial(s.id, 'prop', 'replace', a.id) : null} onRemove={!running ? () => removeMaterial(s.id, 'prop', a.id) : null} />)}
                    {costumes.map((a) => <RefThumb key={a.id} a={a} onReplace={!running ? () => openMaterial(s.id, 'costume', 'replace', a.id) : null} onRemove={!running ? () => removeMaterial(s.id, 'costume', a.id) : null} />)}
<<<<<<< HEAD
                    {ages.map((a) => <RefThumb key={a.id} a={a} onReplace={!running ? () => openMaterial(s.id, 'age', 'replace', a.id) : null} onRemove={!running ? () => removeMaterial(s.id, 'age', a.id) : null} />)}
                    {grids.slice(0, 1).map((a) => (
                      <div key={a.id} style={{ textAlign: 'center', width: 112 }}>
                        {a.image_path
                          ? <img src={fileUrl(projectId, a.image_path)} onClick={() => openPreview(a)} title="点击预览" style={{ width: 104, height: 58, objectFit: 'cover', borderRadius: 8, background: '#000', cursor: 'zoom-in', display: 'block', margin: '0 auto' }} />
                          : <div style={{ width: 104, height: 58, borderRadius: 8, background: '#111', color: '#888', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto', fontSize: 11 }}>分镜图</div>}
                        <div className="muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>{a.name}</div>
                        {!running && (
                          <div className="row" style={{ justifyContent: 'center', gap: 2, marginTop: 2 }}>
                            <Button
                              size="sm" variant="light" className="h-6 min-w-0 px-1.5 text-[10px]"
                              isDisabled={!!activeGridJob(s.id) || busy != null}
                              onPress={() => generateGrid(s)}
                            >{activeGridJob(s.id) ? '生成中…' : '重新生成'}</Button>
                            <Button
                              size="sm" color="danger" variant="light" className="h-6 min-w-0 px-1.5 text-[10px]"
                              isDisabled={!!activeGridJob(s.id) || busy != null}
                              onPress={() => removeGrid(s)}
                            >删除</Button>
                          </div>
                        )}
                      </div>
                    ))}
=======
                    {shownAges.map((a) => <RefThumb key={a.id} a={a} onReplace={!running ? () => openMaterial(s.id, 'age', 'replace', a.id) : null} onRemove={!running ? () => removeMaterial(s.id, 'age', a.id) : null} />)}
>>>>>>> origin/main
                    {voices.map((v, i) => (
                      <div key={i} style={{ textAlign: 'center', width: 190 }}>
                        <audio controls src={fileUrl(projectId, v.voice_ref)} style={{ width: '100%', height: 38 }} title="角色参考音色" />
                        <div className="muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>{v.name}</div>
                      </div>
                    ))}
                    {audios.map((a) => (
                      <div key={a.id} style={{ textAlign: 'center', width: 190 }}>
                        {a.audio_path || a.voice_ref
                          ? <audio controls src={fileUrl(projectId, a.audio_path || a.voice_ref)} style={{ width: '100%', height: 38 }} title="音频素材（旁白音色/音乐/音效）" />
                          : <div className="muted" style={{ fontSize: 11 }}>（无音频文件）</div>}
                        <div className="muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>{a.name}</div>
                        {!running && (
                          <div className="row" style={{ justifyContent: 'center', gap: 4, marginTop: 2 }}>
                            <Button size="sm" variant="light" className="h-6 min-w-0 px-1.5 text-[10px]" onPress={() => openMaterial(s.id, 'audio', 'replace', a.id)}>替换</Button>
                            <Button size="sm" variant="light" className="h-6 min-w-0 px-1.5 text-[10px]" onPress={() => removeMaterial(s.id, 'audio', a.id)}>×</Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : <span className="muted">（无）</span>}
              </div>

              {grids[0] && (
                <details open style={{ marginTop: 8 }}>
                  <summary style={{ cursor: 'pointer' }}>分镜图提示词（{grids[0].description} · 白模 + 纯色额带）</summary>
                  <pre className="logbox" style={{ maxHeight: 150, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{grids[0].prompt || '（无）'}</pre>
                  <div className="logbox" style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>
                    <b>渲染时自动追加：</b>@__MINIMAX_H3_REF_{gridRefIndex(s)}__ 是{grids[0].description}的{gridName(grids[0].description)}分镜参考图，请严格遵循分镜参考图的描述，识别逻辑从左向右从上向下
                  </div>
                </details>
              )}

              <details open style={{ marginTop: 8 }}>
                <summary style={{ cursor: 'pointer' }}>提示词 & 分镜脚本</summary>
                <div style={{ marginTop: 6, display: 'grid', gap: 4 }}>
                  {s.camera && <div><b>镜头：</b>{s.camera}</div>}
                  {s.visual && <div><b>画面：</b>{s.visual}</div>}
                  {s.dialogue && <div><b>台词：</b>{s.dialogue}</div>}
                  {s.narration && <div><b>旁白：</b>{s.narration}</div>}
                  {s.sub_shots && <div><b>子镜头：</b><pre style={{ whiteSpace: 'pre-wrap' }}>{s.sub_shots}</pre></div>}
                </div>
                <div style={{ marginTop: 6 }}>
                  <div className="row justify-between" style={{ alignItems: 'center', marginBottom: 4 }}>
                    <b>视频提示词：</b>
                    {!running && !editPrompt && (
                      <Button size="sm" variant="flat" onPress={() => setEditPrompt({ shotId: s.id, value: s.video_prompt || '' })}>编辑</Button>
                    )}
                  </div>
                  {editPrompt && editPrompt.shotId === s.id ? (
                    <div style={{ display: 'grid', gap: 6 }}>
                      <textarea
                        className="logbox"
                        style={{ minHeight: 160, width: '100%', padding: 8, whiteSpace: 'pre-wrap', resize: 'vertical' }}
                        value={editPrompt.value}
                        onChange={(e) => setEditPrompt({ shotId: s.id, value: e.target.value })}
                      />
                      <div className="row" style={{ gap: 6 }}>
                        <Button size="sm" color="primary" onPress={() => savePrompt(s.id, editPrompt.value, true)}>保存并生成候选</Button>
                        <Button size="sm" variant="flat" onPress={() => savePrompt(s.id, editPrompt.value, false)}>仅保存</Button>
                        <Button size="sm" variant="light" onPress={() => setEditPrompt(null)}>取消</Button>
                      </div>
                    </div>
                  ) : (
                    <pre className="logbox" style={{ maxHeight: 200, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{s.video_prompt || '（未生成）'}</pre>
                  )}
                </div>
                {s.prompt_id && <div className="muted">ComfyUI prompt_id: {s.prompt_id}</div>}
              </details>

              {(() => {
                const vids = candidatesOf(s);
                const sel = selectedOf(s);
                const generating = s.status === 'generating' || s.status === 'running';
                if (!vids.length && !generating) return null;
                return (
                  <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
                    {vids.length > 1 && (
                      <div className="muted" style={{ fontSize: 12 }}>导出用候选视频（左上角勾选一条，默认第一条）</div>
                    )}
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                      {vids.map((v, i) => {
                        const isSel = sel && sel.id === v.id;
                        return (
                          <div key={v.id} style={{ position: 'relative', width: 210 }}>
                            {vids.length > 1 && (
                              <label style={{ position: 'absolute', top: 6, left: 6, zIndex: 2, maxWidth: 'calc(100% - 12px)', display: 'inline-flex', alignItems: 'center', gap: 4, background: 'rgba(0,0,0,0.55)', borderRadius: 6, padding: '2px 6px', cursor: running ? 'default' : 'pointer', overflow: 'hidden' }}>
                                <input type="checkbox" checked={isSel} disabled={running} onChange={() => selectVideo(s.id, v.id)} style={{ flex: '0 0 auto' }} />
                                <span style={{ fontSize: 11, color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>候选 {i + 1}{v.seed ? ' · ' + v.seed : ''}</span>
                              </label>
                            )}
                            <video className="video" controls src={fileUrl(projectId, v.video_path)} style={{ width: '100%', borderRadius: 8, outline: isSel ? '2px solid #006FEE' : 'none', outlineOffset: 2 }} />
                          </div>
                        );
                      })}
                      {generating && (
                        <div style={{ width: 210, height: 120, border: '1px dashed #999', borderRadius: 8, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, color: '#999', fontSize: 12 }}>
                          <Spinner size="sm" />
                          <span>候选视频生成中…</span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
              {s.error && <p className="m-0 text-danger">错误：{s.error}</p>}
              <div className="row" style={{ marginTop: 8 }}>
                <Input size="sm" className="flex-1" placeholder="反馈（如：镜头拉近 / 让人物微笑），留空直接渲染；有内容会先问是否 LLM 改写" value={feedback[s.id] || ''} onChange={(e) => setFeedback({ ...feedback, [s.id]: e.target.value })} />
                <Button size="sm" variant="flat" isDisabled={!!activeJobFor(s.id) || busy != null || running} onPress={() => polishPrompt(s.id)}>多轮打磨提示词</Button>
                {(() => {
                  const job = activeJobFor(s.id);
                  return (
                    <Button size="sm" isDisabled={!!job} onPress={() => onAddCandidate(s.id)}>
                      {job ? (job.status === 'queued' ? '⏳ 排队中' : '生成中…') : '＋ 生成候选'}
                    </Button>
                  );
                })()}
              </div>
            </CardBody>
          </Card>
        );
      })}
      {/* 空态按**当前筛选后**的列表判断：按章节筛选时，其它章节有分镜也会让这里永远不显示提示，
          用户看着「共 0 镜」却一句话都没有（旧写法判的是 shots.length） */}
      {!shown.length && <p className="muted">暂无分镜-请先生成素材</p>}

      <Modal
        isOpen={!!preview} size="3xl" backdrop="blur"
        onClose={() => { setPreview(null); setPreviewPrompt(''); setPreviewBusy(''); }}
      >
        <ModalContent>
          {() => (
            <ModalBody className="items-center py-6">
              {preview && <img src={fileUrl(projectId, preview.image_path)} className="max-w-full max-h-[70vh] rounded-md" />}
              <div className="mt-2"><b>{preview && preview.name}</b> <span className="muted">{preview && preview.category}</span></div>
              {previewShot && (
                <div style={{ width: '100%', marginTop: 10, display: 'grid', gap: 8 }}>
                  <div className="row justify-between" style={{ alignItems: 'center', gap: 8 }}>
                    <b>分镜提示词</b>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {previewDirty ? '有未保存的修改' : '已保存'} · 镜 {previewShot.idx}
                    </span>
                  </div>
                  <textarea
                    className="logbox"
                    style={{ minHeight: 200, maxHeight: '38vh', width: '100%', padding: 10, whiteSpace: 'pre-wrap', resize: 'vertical' }}
                    value={previewPrompt}
                    disabled={!!previewBusy || running}
                    onChange={(e) => setPreviewPrompt(e.target.value)}
                    placeholder="分镜图提示词"
                  />
                  <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Button
                      size="sm" variant="flat"
                      isDisabled={!!previewBusy || running}
                      onPress={() => savePreviewPrompt(false)}
                    >{previewBusy === 'save' ? '保存中…' : '保存'}</Button>
                    <Button
                      size="sm" color="primary"
                      isDisabled={!!previewBusy || running}
                      onPress={() => savePreviewPrompt(true)}
                    >{previewBusy === 'sync' ? '更新中…' : '更新视频提示词'}</Button>
                    <span className="muted" style={{ fontSize: 12 }}>「保存」只存分镜提示词；「更新视频提示词」会把它同步进视频提示词，原有画面描述保留。</span>
                  </div>
                  <div className="logbox" style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>
                    <b>更新后会追加到视频提示词：</b>【分镜提示词】{previewPrompt.trim() || '（空）'}【/分镜提示词】
                  </div>
                </div>
              )}
            </ModalBody>
          )}
        </ModalContent>
      </Modal>

      <Modal isOpen={!!ask} size="sm" backdrop="blur" onClose={() => setAsk(null)}>
        <ModalContent>
          {() => (
            <>
              <ModalHeader>检测到反馈，需要 LLM 改写提示词</ModalHeader>
              <ModalBody>
                <p className="muted whitespace-pre-line">反馈：{ask ? feedback[ask] || '' : ''}</p>
                <p>LLM 改写完成后，是否继续生成候选视频（追加）？</p>
              </ModalBody>
              <ModalFooter>
                <Button size="sm" color="primary" onPress={() => { const id = ask; setAsk(null); regen(id, true, true); }}>是 · LLM 后生成候选</Button>
                <Button size="sm" variant="flat" onPress={() => { const id = ask; setAsk(null); regen(id, false, true); }}>否 · 只做 LLM，不渲染</Button>
                <Button size="sm" variant="light" onPress={() => setAsk(null)}>取消</Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      {materialPicker && (
        <ShotMaterialPicker
          projectId={projectId}
          assets={assets}
          category={materialPicker.category}
          mode={materialPicker.mode}
          replaceAssetId={materialPicker.replaceAssetId}
          assignedIds={asArr((shots.find((s) => s.id === materialPicker.shotId) || {})[MATERIAL_FIELD[materialPicker.category]])}
          charIds={asArr((shots.find((s) => s.id === materialPicker.shotId) || {}).character_ids)}
          onPick={applyMaterial}
          onCancel={() => setMaterialPicker(null)}
        />
      )}
      <LoadingOverlay show={!!busy} text={busy} />
    </div>
  );
}
