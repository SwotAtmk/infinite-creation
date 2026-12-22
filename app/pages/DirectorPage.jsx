'use client';
// 3D 导演台：three.js 视口 + 资产栏 + 属性面板 + 时间轴
import { useState, useRef, useEffect, useCallback } from 'react';
import { Button, Input, Select, SelectItem, Slider, Tabs, Tab, Chip, Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Textarea } from './directoui.jsx';
import { api } from '../api-client.js';
import { useToast } from '../studio/components/toast.jsx';
import { selectKeys, pickKey } from './shared.js';
import {
  ACTOR_GEOMETRIES, PROP_GEOMETRIES, PROP_GROUPS, PROP_PRESETS,
  PROP_LABELS, PROP_GROUP_LABELS,
  MOVE_PRESETS, MOVE_GROUPS, MOVE_LABELS, MOVE_GROUP_LABELS, CAMERA_PRESETS, ACTOR_POSES, POSE_PRESET_IDS,
  POSE_PARAMETERS, MAX_PROPS, MAX_CAMERAS, ACTOR_COLORS,
} from '../../lib/director/constants.js';
import { CHARACTER_COLORS } from '../../lib/core/shot-grid.js';
import { MountSync, MOUNT_SOCKETS, MOUNT_SOCKET_LABELS } from '../../lib/director/mounts.js';
// 静态 import：以前用 await import() 会生成独立 chunk，浏览器可能缓存旧版导致导出格式改动不生效
import { Exporter } from '../../lib/director/exporter.js';
import { reaimCameraAtActor, cameraForward, shiftCamsWithObject, AIM_TARGET_HEIGHT } from '../../lib/director/camera-rig.js';
import { canonicalPose } from '../../lib/director/rig.js';
const mountSync = new MountSync();

// 姿态预设中文名（reveric 22 预设）
const POSE_LABELS = {
  neutral: '标准站立', t_pose: 'T 字站姿', walk: '行走', run: '奔跑', sit: '坐姿',
  squat: '蹲', kneel: '单膝跪', kneel_both: '双膝跪', hands_hips: '叉腰',
  lean: '倚靠', bow: '鞠躬', think: '思考', fight: '战斗架势', kick: '踢腿',
  throw: '投掷', push: '推', wave: '挥手', point: '指向前方', raise_hand: '举手',
  cheer: '欢呼', arms_crossed: '抱臂', phone: '打电话',
};
// 26 姿态参数按身体部位分组（滑杆按组折叠，避免面板过长）
const POSE_GROUPS = [
  { title: '躯干', params: ['body_pitch', 'body_yaw', 'body_roll', 'torso_pitch', 'torso_yaw', 'torso_roll'] },
  { title: '头部', params: ['head_pitch', 'head_yaw', 'head_roll'] },
  { title: '左臂', params: ['left_shoulder_raise', 'left_shoulder_abduct', 'left_shoulder_twist', 'left_elbow_bend'] },
  { title: '右臂', params: ['right_shoulder_raise', 'right_shoulder_abduct', 'right_shoulder_twist', 'right_elbow_bend'] },
  { title: '左腿', params: ['left_hip_raise', 'left_hip_abduct', 'left_hip_twist', 'left_knee_bend'] },
  { title: '右腿', params: ['right_hip_raise', 'right_hip_abduct', 'right_hip_twist', 'right_knee_bend'] },
  { title: '根偏移', params: ['root_offset_y'] },
];
const POSE_RANGES = Object.fromEntries(POSE_PARAMETERS);
// HeroUI Select 的 onSelectionChange 参数是 Set（不是裸字符串），统一取首个 key
function selKey(k) {
  if (k instanceof Set) return [...k][0] ?? '';
  if (k && typeof k === 'object' && 'currentKey' in k) return String(k.currentKey ?? '');
  return k == null ? '' : String(k);
}
// 导出分辨率：360p / 480p，支持 16:9 横屏和 9:16 竖屏
const RESOLUTIONS = {
  '360p': { '16:9': [640, 360], '9:16': [360, 640] },
  '480p': { '16:9': [854, 480], '9:16': [480, 854] },
};
// 行动路径运动函数
const MOTION_LABEL = { linear: '匀速', ease_in: '起步加速', ease_out: '末段减速', ease_in_out: '先加速后减速' };
const FRAME_PX = 8; // 时间轴每帧像素宽度（与刻度/指示器一致）

// 镜头段：按起点排序并补全 end_frame（省略时到下一段起点或片尾）
// 段外回主镜头，段内只启用该段机位——保证任意时刻只有一个机位生效。
function cutSegments(d) {
  const duration = d?.duration_frames || 96;
  const cuts = (d?.camera_cuts || []).slice().sort((a, b) => a.frame - b.frame);
  return cuts.map((c, i) => ({ ...c,
    end_frame: Number.isInteger(c.end_frame) ? Math.min(c.end_frame, duration) : (cuts[i + 1]?.frame ?? duration),
  }));
}

// 同一机位的运镜区间不得重叠（schema 硬约束，保存时 normalize 会丢弃重叠者）。
// 按 atFrame 定位其所在空档，返回可占用的 [low, high]。
function moveGap(d, cameraId, excludeId, atFrame) {
  const duration = d?.duration_frames || 96;
  const others = (d?.camera_moves || [])
    .filter(m => m.id !== excludeId && m.camera_id === cameraId)
    .sort((a, b) => a.start_frame - b.start_frame);
  let low = 0, high = duration;
  for (const m of others) {
    if (m.start_frame >= atFrame) { high = Math.min(high, m.start_frame); break; }
    low = Math.max(low, m.end_frame);
  }
  return { low, high: Math.max(low + 1, high) };
}
function clampMoveRange(d, cameraId, excludeId, start, end) {
  const { low, high } = moveGap(d, cameraId, excludeId, start);
  const s = Math.max(low, Math.min(Math.round(start) || 0, high - 1));
  const e = Math.max(s + 1, Math.min(Math.round(end) || s + 1, high));
  return { start_frame: s, end_frame: e };
}

export default function DirectorPage() {
  const toast = useToast();
  const canvasRef = useRef(null);
  const sceneRef = useRef(null);
  const actorMgrRef = useRef(null);
  const propMgrRef = useRef(null);
  const camMgrRef = useRef(null);
  const pathMgrRef = useRef(null);
  const timelineRef = useRef(null);
  const docRef = useRef(null);
  const classesRef = useRef(null);
  // 播放循环在初始化时绑定回调，必须用 ref 指向最新的 syncFrame，
  // 否则闭包里的 cameraPreview 等状态永远是最初的值（表现为点播放不切镜）
  const syncFrameRef = useRef(null);

  const [doc, setDoc] = useState(null);
  const [projectId, setProjectId] = useState('');
  const undoStackRef = useRef([]);   // 撤销栈：操作前的场景快照
  const redoStackRef = useRef([]);   // 重做栈
  const [, setHistTick] = useState(0); // 触发上一步/下一步按钮刷新
  const [selectedId, setSelectedId] = useState(null);
  const [selectedType, setSelectedType] = useState(null); // actor|prop|camera|move
  const [selectedMoveId, setSelectedMoveId] = useState(null); // 当前选中的运镜（属性面板用）
  const [leftTab, setLeftTab] = useState('actors');
  const [currentFrame, setCurrentFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [assetModal, setAssetModal] = useState(null); // {type:'actor'|'prop', geometryKey}
  const [moveModal, setMoveModal] = useState(null); // {cameraId}
  const [shotRefsOpen, setShotRefsOpen] = useState(false); // 分镜参考帧清单
  const [shotRefs, setShotRefs] = useState([]);
  const [shotPicker, setShotPicker] = useState(null); // {projectId, projects, shots, chapters, chapter, selected:Set, loading, step:'shot'|'mode', mode:null|'model'|'panorama'|'gaussian', importing}
  const [importing, setImporting] = useState(false);
  const [panoBusy, setPanoBusy] = useState(false); // 场景图全景模式：360° 全景图生成中
  const [gaussianModal, setGaussianModal] = useState(null); // {phase:'generating'|'ready'|'error', label, pct, result, error}
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [aiMessages, setAiMessages] = useState([]); // {role:'user'|'assistant', content}
  const [aiInput, setAiInput] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [showPaths, setShowPaths] = useState(false);
  const [selectedPathId, setSelectedPathId] = useState(null); // 路径详情页选中的路径
  const [cameraPreview, setCameraPreview] = useState(false);
  const [previewCamId, setPreviewCamId] = useState(null); // 机位预览中正在预览的相机 id（多相机可切换）
  const [exportingVideo, setExportingVideo] = useState(false);
  const [exportProgress, setExportProgress] = useState('');
  const [exportRes, setExportRes] = useState('360p'); // 导出分辨率：360p / 480p
  const [exportRatio, setExportRatio] = useState('16:9'); // 导出画幅：16:9 横屏 / 9:16 竖屏
  const [exportMode, setExportMode] = useState('color'); // 导出模式：color 常规 / depth 深度灰度
  const [exportFps, setExportFps] = useState('12'); // 导出帧率（帧/秒）：6 / 12 / 24；场景 24fps 时按比例抽样
  const [exportPreviewOpen, setExportPreviewOpen] = useState(false); // 导出预演设置弹框
  const [loading, setLoading] = useState(true);

  // 开发自动更新：轮询服务版本，服务重启（代码变更）后自动 reload。
  // 放 useEffect 而不是 layout 的 script：dangerouslySetInnerHTML 的 script 在 hydration 时会被替换、不执行。
  useEffect(() => {
    if (!/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) return;
    let v = null;
    const timer = setInterval(async () => {
      try {
        const r = await fetch('/api/dev-version', { cache: 'no-store' });
        const d = await r.json();
        if (!d?.version) return;
        if (v === null) { v = d.version; return; }
        if (d.version !== v) location.reload();
      } catch { /* 服务重启期间连接失败，忽略 */ }
    }, 3000);
    return () => clearInterval(timer);
  }, []);

  // 初始化场景
  useEffect(() => {
    let disposed = false;
    (async () => {
      const { DirectorScene } = await import('../../lib/director/scene.js');
      const { ActorManager } = await import('../../lib/director/actors.js');
      const { PropManager } = await import('../../lib/director/props.js');
      const { CameraManager } = await import('../../lib/director/cameras.js');
      const { PathManager } = await import('../../lib/director/paths.js');
      const { TimelineManager } = await import('../../lib/director/timeline.js');
      const { resolveMoves } = await import('../../lib/director/moves.js');
      const { defaultDocument } = await import('../../lib/director/schema.js');
      if (disposed) return;
      classesRef.current = { ActorManager, PropManager, CameraManager, PathManager, TimelineManager, resolveMoves };
      const d = defaultDocument();
      docRef.current = d;
      const scene = new DirectorScene(canvasRef.current, d);
      sceneRef.current = scene;
      actorMgrRef.current = new ActorManager(scene);
      propMgrRef.current = new PropManager(scene);
      camMgrRef.current = new CameraManager(scene, d);
      pathMgrRef.current = new PathManager(scene);
      timelineRef.current = new TimelineManager(d);
      scene.onFrameSelect = (f) => syncFrameRef.current?.(f);
      // XYZ 拖动框：拖动前记撤销栈，拖动中回写 doc.position，松手后刷新属性面板
      scene.onTransformStart = () => pushUndo();
      scene.onTransformChange = (id, pos) => {
        const obj = (docRef.current?.objects || []).find(o => o.id === id);
        if (!obj) return;
        const prev = Array.isArray(obj.position) ? obj.position : [0, 0, 0];
        obj.position = pos;
        // 被挪动的对象若正是某些机位的注视目标（look_at + object/bone），机位随它平移，保持取景角度/距离
        syncCamsWithObject(id, [pos[0] - (prev[0] || 0), pos[1] - (prev[1] || 0), pos[2] - (prev[2] || 0)]);
      };
      scene.onTransformEnd = () => {
        setDoc({ ...docRef.current });
        markDirty();
      };
      setDoc(d);
      setLoading(false);
      // 加载已有工程：优先用作品集卡片带来的 ?id= 深链，否则载入最近更新的工程
      try {
        const urlId = new URLSearchParams(window.location.search).get('id');
        let target = null;
        if (urlId) {
          target = await api.get('/api/director/projects/' + urlId).catch(() => null);
        }
        if (!target?.document) {
          const projects = await api.get('/api/director/projects?pageSize=1');
          if (projects.items?.length) target = { id: projects.items[0].id };
        }
        if (target?.id) {
          await loadProject(target.id);
          // 深链进入后把 id 回写到 URL，刷新页面仍能恢复同一工程
          if (!urlId) window.history.replaceState(null, '', '/?mode=director&id=' + encodeURIComponent(target.id));
        }
      } catch {}
      // resize
      const onResize = () => {
        const c = canvasRef.current;
        if (c) scene.resize(c.clientWidth, c.clientHeight);
      };
      onResize();
      scene.render();
      syncFrame(0);
      window.addEventListener('resize', onResize);
      return () => { window.removeEventListener('resize', onResize); };
    })();
    return () => { disposed = true; };
  }, []);

  // 应用文档到场景（加载工程 / 恢复历史快照共用）
  async function applyDocument(d) {
    // 旧工程存的是暗光基线（0.18/1.0），迁移到新基线以免面板值与渲染不符。
    if (d.lighting) {
      if ((d.lighting.ambient_intensity ?? 0) < 0.55) d.lighting.ambient_intensity = 0.85;
      if ((d.lighting.key_intensity ?? 0) < 1.2) d.lighting.key_intensity = 1.6;
    }
    docRef.current = d;
    setDoc(d);
    const scene = sceneRef.current;
    if (!scene || !classesRef.current) return;
    const { ActorManager, PropManager, CameraManager, PathManager, TimelineManager } = classesRef.current;
    // 清空场景所有子对象（Scene 无 clear() 方法，手动移除）
    while (scene.scene.children.length > 0) {
      const child = scene.scene.children[0];
      scene.scene.remove(child);
      if (child.isTransformControlsRoot) continue; // 变换框 helper 复用，不能 dispose 其内部几何/材质
      if (child.geometry) child.geometry.dispose?.();
      if (child.material) {
        if (Array.isArray(child.material)) child.material.forEach(m => m.dispose?.());
        else child.material.dispose?.();
      }
    }
    scene.objects3d.clear();
    scene.doc = d;
    scene._setupLights();
    scene._setupGround();
    // 场景图全景模式：doc.panorama.panorama 存在时用 360° 等距柱状全景图当环境背景；否则恢复纯色背景 + 白模地面
    await scene.setPanorama(d.panorama);
    // 高斯场景背景：仅当 doc.gaussian 与当前全景图匹配时才恢复（导入别的场景后不复用旧高斯）；
    // 先清理上一个工程可能残留的高斯引用（children 已被清空，但 scene.gaussianViewer 引用还在）。
    scene.clearGaussian(false);
    const gm = d.gaussian;
    const gaussMatches = gm?.url && (!gm.panorama || gm.panorama === d.panorama?.panorama);
    if (gaussMatches) {
      await scene.setGaussian(gm);
      const gy = Number.isFinite(gm.yaw) ? gm.yaw : (Number.isFinite(d.panorama?.yaw) ? d.panorama.yaw : Math.PI / 2);
      scene.frameGaussianView(gy);
    }
    actorMgrRef.current = new ActorManager(scene);
    propMgrRef.current = new PropManager(scene);
    camMgrRef.current = new CameraManager(scene, d);
    pathMgrRef.current = new PathManager(scene);
    timelineRef.current = new TimelineManager(d);
    // 加载角色和道具
    for (const obj of d.objects) {
      if (obj.kind === 'actor') await actorMgrRef.current.add(obj);
      else await propMgrRef.current.add(obj);
    }
    // 加载相机
    for (const cam of d.cameras) camMgrRef.current.add(cam);
    if (d.default_camera_id) camMgrRef.current.setActive(d.default_camera_id);
    // 加载路径
    for (const p of d.motion_paths || []) {
      pathMgrRef.current.add(p);
      if (showPaths) pathMgrRef.current.show(p.id, true);
    }
    // 自由曲线运镜：重建曲线预览线
    for (const mv of d.camera_moves || []) {
      if (mv.kind === 'custom' && Array.isArray(mv.points) && mv.points.length >= 2) {
        rebuildCurvePreview(mv.id);
      }
    }
    // 导入/加载后容器尺寸可能已变化（初始缓冲区 800×400 与实际容器不符 → 画面拉伸变形），用实际尺寸重设
    const c = scene.canvas;
    if (c && c.clientWidth && c.clientHeight) scene.resize(c.clientWidth, c.clientHeight);
    // 清空 children 时移走了变换框 helper，重建对象后重新 attach 到当前选中物品
    const sp = scene.selectedId ? propMgrRef.current?.get(scene.selectedId) : null;
    scene.select(scene.selectedId, { allowGizmo: !sp?.def?.mount });
    scene.render();
    syncFrame(currentFrame);
  }

  // 加载生成好的高斯场景并写入 doc（随工程保存）
  async function loadGaussianResult(result) {
    const scene = sceneRef.current;
    const d = docRef.current;
    if (!scene || !d || !result?.url) return;
    await scene.setGaussian({ url: result.url, yaw: result.yaw, panorama: d.panorama?.panorama });
    const yaw = Number.isFinite(result.yaw) ? result.yaw : (Number.isFinite(d.panorama?.yaw) ? d.panorama.yaw : Math.PI / 2);
    scene.frameGaussianView(yaw);
    d.gaussian = {
      url: result.url, yaw: result.yaw, panorama: d.panorama?.panorama,
      source: result.source, kind: result.kind, count: result.count,
    };
    markDirty();
  }

  // 按场景参考图（或全景图）现场生成精简高斯并自动加载（由导入弹框「使用高斯场景」触发，无顶栏按钮）。
  // 基于当前导入的场景图片重建，绝不复用旧场景的 .ply。
  async function generateAndLoadGaussian({ imageUrl = null, panoramaUrl = null, yaw = null, askBeforeLoad = false }) {
    if (!imageUrl && !panoramaUrl) { toast.error('没有可用的场景图片，无法生成高斯场景'); return; }
    const args = { imageUrl, panoramaUrl, yaw, askBeforeLoad };
    setGaussianModal({ phase: 'generating', label: '准备场景参考图…', pct: 5, args });
    try {
      const r = await api.post('/api/director/gaussian', {
        projectId, ...(imageUrl ? { imageUrl } : { panoramaUrl }), yaw,
      });
      const finish = async (result) => {
        if (askBeforeLoad) {
          setGaussianModal({ phase: 'ready', result, args });
          return;
        }
        await loadGaussianResult(result);
        setGaussianModal(null);
        toast.success('已生成并加载当前场景的 3D 高斯背景');
      };
      if (r.done) { await finish(r.result); return; }
      const jobId = r.jobId;
      const poll = async () => {
        let j;
        try { j = await api.get('/api/director/gaussian?jobId=' + encodeURIComponent(jobId)); }
        catch (e) { setGaussianModal({ phase: 'error', error: e.message, args }); return; }
        if (j.phase === 'error' || j.error) {
          setGaussianModal({ phase: 'error', error: j.error || '生成失败', args });
        } else if (j.done) {
          try { await finish(j.result); }
          catch (e) { setGaussianModal({ phase: 'error', error: '加载高斯场景失败：' + e.message, args }); }
        } else {
          const label = j.phase === 'simplify' ? '精简高斯点云，去掉散乱碎点…'
            : j.phase === 'reconstruct' ? 'SHARP 正在重建 3D 高斯场景（约 20 秒）…' : '裁切当前场景正前方视角…';
          setGaussianModal({ phase: 'generating', label, pct: j.pct || 20, args });
          setTimeout(poll, 900);
        }
      };
      setTimeout(poll, 600);
    } catch (e) {
      setGaussianModal({ phase: 'error', error: e.message, args });
    }
  }

  // 弹框中用户确认加载（askBeforeLoad 分支）
  async function confirmLoadGaussian() {
    const result = gaussianModal?.result;
    try {
      await loadGaussianResult(result);
      setGaussianModal(null);
      toast.success('已加载当前场景的 3D 高斯背景');
    } catch (e) {
      toast.error('加载高斯场景失败：' + e.message);
    }
  }

  // 新建工程
  async function newProject() {
    const p = await api.post('/api/director/projects', { name: '新导演台工程', type: 'director' });
    await loadProject(p.id);
  }

  // 加载工程
  async function loadProject(id) {
    try {
      const p = await api.get('/api/director/projects/' + id);
      let d = p.document;
      if (!d || !Array.isArray(d.objects) || !Array.isArray(d.cameras)) {
        // 旧工程可能没有 document（或结构不完整）：用空白文档兜底，不让整个页面崩掉
        const { defaultDocument } = await import('../../lib/director/schema.js');
        d = defaultDocument();
      }
      // 白色皮肤适配：旧工程存的深色背景迁移到浅灰白；灯光收敛防水面过曝
      if (d.output?.background && ['#101418', '#0f1115'].includes(String(d.output.background).toLowerCase())) {
        d.output.background = '#F2F4F8';
        if (d.lighting?.ambient_intensity >= 0.85) d.lighting.ambient_intensity = 0.55;
        if (d.lighting?.key_intensity >= 1.6) d.lighting.key_intensity = 1.1;
      }
      // 工程行名是作品集展示名：载入时同步到文档 title，顶栏改名保存后两边一致
      if (p.name && p.name !== '新导演台工程') d.title = p.name;
      // 旧工程里角色都是默认灰（无法区分人物）：加载时按序分配区分色
      let actorIdx = 0;
      for (const o of d.objects || []) {
        if (o.kind === 'actor' && (!o.color || o.color.toLowerCase() === '#bdbdbd')) {
          o.color = ACTOR_COLORS[actorIdx % ACTOR_COLORS.length];
          actorIdx++;
        }
      }
      await applyDocument(d);
      if (d.panorama?.panorama) framePanoramaView(d);
      setProjectId(id);
    } catch (e) { toast.error(e.message); }
  }

  // 同步某帧：关键帧轨道 + 运镜 + 机位预览（不改动文档里的机位基准值）
  // skipRender：导出预演时由 Exporter 统一渲染，跳过这里避免双重渲染拖慢导出
  function syncFrame(frame, skipRender = false) {
    setCurrentFrame(frame);
    const scene = sceneRef.current;
    const d = docRef.current;
    if (!scene || !d) return;
    scene.currentFrame = frame;
    timelineRef.current?.applyFrame(frame, actorMgrRef.current, propMgrRef.current, camMgrRef.current);
    // 运动路径：帧落在 [start_frame, end_frame] 内时，按弧长采样覆盖目标对象位置
    for (const p of d.motion_paths || []) {
      if (frame < p.start_frame || frame > p.end_frame) continue;
      const t = (frame - p.start_frame) / Math.max(1, p.end_frame - p.start_frame);
      const pos = pathMgrRef.current?.sample(p.id, t);
      if (!pos) continue;
      if (actorMgrRef.current?.get(p.target_id)) actorMgrRef.current.setPosition(p.target_id, [pos.x, pos.y, pos.z]);
      else if (propMgrRef.current?.get(p.target_id)) propMgrRef.current.setPosition(p.target_id, [pos.x, pos.y, pos.z]);
      else if (camMgrRef.current?.get(p.target_id)) {
        // 镜头寻路：采样点写回相机 def.position，后续 _apply 用它并 look_at 目标对象
        camMgrRef.current.get(p.target_id).position = [pos.x, pos.y, pos.z];
      }
    }
    const { resolveMoves } = classesRef.current || {};
    // 镜头段：每个段 [frame, end_frame) 内只启用它指定的机位；段外一律回主镜头（default_camera_id）。
    // 这样“自动切镜头”=段起点切入、段终点自动切回，时间范围内永远只有一个机位在生效。
    let camId = d.default_camera_id;
    const cuts = cutSegments(d);
    const seg = cuts.find(c => frame >= c.frame && frame < c.end_frame);
    if (seg) camId = seg.camera_id || camId;
    if (camId && camMgrRef.current?.get(camId) && camMgrRef.current.activeCamera?.id !== camId) {
      camMgrRef.current.setActive(camId);
    }
    const active = camMgrRef.current?.activeCamera;
    if (active && resolveMoves) {
      const resolved = resolveMoves(d.camera_moves || [], d.cameras || [], d.objects || [], d.duration_frames || 96);
      const move = resolved.find(m => m.camera_id === active.id && frame >= m.start_frame && frame <= m.end_frame);
      const tmp = { ...active };
      if (move) camMgrRef.current.applyMove(tmp, frame, move);
      camMgrRef.current._apply(tmp, frame);
    }
    // 机位预览跟随当前激活机位（切镜切换后自动换视角）
    if (cameraPreview && active?._three && scene.renderCamera !== active._three) {
      scene.renderCamera = active._three;
      if (canvasRef.current) {
        scene.renderCamera.aspect = canvasRef.current.clientWidth / Math.max(1, canvasRef.current.clientHeight);
        scene.renderCamera.updateProjectionMatrix();
      }
    }
    // 道具挂载同步：手持/背负道具跟随角色骨骼世界变换（移动、转身、摆姿态都自动跟随）
    mountSync.syncAll(actorMgrRef.current, propMgrRef.current);
    if (!skipRender) scene.requestRender();
  }
  // 每次渲染刷新引用：播放循环通过它调用到最新闭包（含最新的 cameraPreview / 镜头段）
  syncFrameRef.current = syncFrame;

  // 从 manager 提取当前场景的纯数据快照（无环、不嵌 history）——保存/撤销/布景历史共用
  function snapshotScene() {
    const d = docRef.current;
    const objects = [];
    for (const [id, actor] of actorMgrRef.current?.actors || []) {
      objects.push({ id, kind: 'actor', name: actor.def.name, geometry_key: actor.def.geometry_key,
        position: [actor.model.position.x, actor.model.position.y, actor.model.position.z],
        rotation: [actor.model.quaternion.x, actor.model.quaternion.y, actor.model.quaternion.z, actor.model.quaternion.w],
        scale: [actor.model.scale.x, actor.model.scale.y, actor.model.scale.z],
        visible: actor.model.visible, color: actor.def.color || '#bdbdbd', pose: actor.def.pose || {} });
    }
    for (const [id, prop] of propMgrRef.current?.props || []) {
      objects.push({ id, kind: 'prop', name: prop.def.name, geometry_key: prop.def.geometry_key,
        position: [prop.model.position.x, prop.model.position.y, prop.model.position.z],
        rotation: [prop.model.quaternion.x, prop.model.quaternion.y, prop.model.quaternion.z, prop.model.quaternion.w],
        scale: [prop.model.scale.x, prop.model.scale.y, prop.model.scale.z],
        visible: prop.model.visible, color: prop.def.color || '#bdbdbd',
        ...(prop.def.mount ? { mount: { actor_id: prop.def.mount.actor_id, socket: prop.def.mount.socket } } : {}),
        ...(prop.def.model_url ? { model_url: prop.def.model_url } : {}) });
    }
    const cameras = [];
    for (const [id, cam] of camMgrRef.current?.cameras || []) {
      cameras.push({ id, name: cam.name || id, orientation_mode: cam.orientation_mode,
        position: cam.position || [0, 2, 5], rotation: cam.rotation || [0,0,0,1],
        focal_length_mm: cam.focal_length_mm || 50, focus_distance_m: cam.focus_distance_m || 5,
        aperture_fstop: cam.aperture_fstop || 0, sensor_height_mm: cam.sensor_height_mm || 24,
        near: cam.near || 0.1, far: cam.far || 100,
        roll: cam.roll || 0, shift_x: cam.shift_x || 0, shift_y: cam.shift_y || 0,
        camera_target: cam.camera_target || { mode: 'point', point: [0,1,0] } });
    }
    const scene = { ...d, objects, cameras, title: d.title };
    const { history: _h, exports: _e, ...pure } = scene; // 快照不嵌历史/导出记录
    return JSON.parse(JSON.stringify(pure)); // 深拷贝，切断引用
  }

  // 记录一步到撤销栈（操作前调用），同时清空重做栈
  function pushUndo() {
    if (!docRef.current || !sceneRef.current) return;
    const snap = snapshotScene();
    undoStackRef.current = [...undoStackRef.current.slice(-49), snap]; // 上限 50
    redoStackRef.current = [];
    setHistTick(t => t + 1);
  }

  // 撤销 / 重做：弹出快照 → applyDocument 重建场景
  async function undo() {
    const stack = undoStackRef.current;
    if (!stack.length) return;
    const prev = stack[stack.length - 1];
    const current = snapshotScene();
    redoStackRef.current = [...redoStackRef.current, current];
    undoStackRef.current = stack.slice(0, -1);
    setHistTick(t => t + 1);
    await applyDocument(prev);
    markDirty();
  }
  async function redo() {
    const stack = redoStackRef.current;
    if (!stack.length) return;
    const next = stack[stack.length - 1];
    const current = snapshotScene();
    undoStackRef.current = [...undoStackRef.current, current];
    redoStackRef.current = stack.slice(0, -1);
    setHistTick(t => t + 1);
    await applyDocument(next);
    markDirty();
  }

  // 保存工程（同时自动记入布景历史）
  async function saveProject() {
    // 首次保存：内联创建工程并直接保存当前场景（不能走 newProject——它会 loadProject 空工程清掉当前场景）
    let pid = projectId;
    if (!pid) {
      const name = (docRef.current?.title || '').trim() || '未命名工程';
      const p = await api.post('/api/director/projects', { name, type: 'director' });
      pid = p.id;
      setProjectId(pid);
      window.history.replaceState(null, '', '/?mode=director&id=' + encodeURIComponent(pid));
    }
    try {
      const d = docRef.current;
      const snapshot = snapshotScene();
      const prevHistory = Array.isArray(d.history) ? d.history : [];
      const history = [...prevHistory, { revision: prevHistory.length + 1, savedAt: new Date().toISOString(), document: snapshot }];
      const persisted = { ...snapshot, history: history.slice(-10), exports: d.exports || [] };
      // title 一并上送：顶栏改名后保存，作品集列表同步更新
      await api.put('/api/director/projects/' + pid, { document: persisted, name: (d.title || '').trim() || '未命名工程' });
      docRef.current = persisted;
      setDoc(persisted);
      clearDirty();
    } catch (e) { toast.error(e.message); }
  }

  // 改角色颜色（值存在 def 上，manager 把颜色写到材质，保存时持久化）
  function changeActorColor(id, color) {
    const actor = actorMgrRef.current?.get(id);
    if (!actor) return;
    pushUndo();
    actor.def.color = color;
    // 同步 docRef：列表色点读的是 doc.objects，不改这里色点要等保存才刷新
    const obj = (docRef.current?.objects || []).find(o => o.id === id);
    if (obj) obj.color = color;
    actorMgrRef.current.setColor(id, color);
    markDirty();
    setDoc({ ...docRef.current });
    sceneRef.current?.render();
  }

  // 删除角色：同时解除挂到该角色的道具（道具留原地，避免悬空挂载）
  function deleteActor(id) {
    pushUndo();
    const d = docRef.current;
    d.objects = d.objects.filter(o => o.id !== id);
    for (const o of d.objects) {
      if (o.kind === 'prop' && o.mount?.actor_id === id) {
        const p = propMgrRef.current?.props.get(o.id);
        if (p) p.def.mount = null;
        delete o.mount;
      }
    }
    actorMgrRef.current?.remove(id);
    sceneRef.current?.select(null);
    setSelectedId(null); setSelectedType(null);
    setDoc({ ...docRef.current }); // 显式刷新列表（不依赖 pushUndo 的副作用）
    sceneRef.current?.render();
  }

  // 复制角色（位置右移 1 米便于区分）
  async function duplicateActor(id) {
    pushUndo();
    const actor = actorMgrRef.current?.get(id);
    if (!actor) return;
    const d = docRef.current;
    const newId = crypto.randomUUID();
    const def = {
      ...actor.def, id: newId, name: actor.def.name + ' 副本',
      position: [actor.def.position[0] + 1, actor.def.position[1], actor.def.position[2]],
    };
    d.objects.push(def);
    await actorMgrRef.current.add(def);
    selectObject(newId, 'actor');
    sceneRef.current?.render();
  }

  // 添加角色
  async function addActor(geometryKey) {
    pushUndo();
    const d = docRef.current;
    const id = crypto.randomUUID();
    const actorCount = d.objects.filter(o => o.kind === 'actor').length;
    const def = { id, kind: 'actor', name: '角色' + (actorCount + 1),
      geometry_key: geometryKey, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
      visible: true, color: ACTOR_COLORS[actorCount % ACTOR_COLORS.length], pose: {} };
    d.objects.push(def);
    await actorMgrRef.current.add(def);
    selectObject(id, 'actor');
    setAssetModal(null);
    sceneRef.current?.render();
  }

  // 添加道具
  async function addProp(geometryKey) {
    const d = docRef.current;
    if ((d.objects || []).filter(o => o.kind === 'prop').length >= MAX_PROPS) {
      toast.error('道具已达上限 ' + MAX_PROPS + ' 个，请先删除部分道具'); return;
    }
    pushUndo();
    const id = crypto.randomUUID();
    const shortName = geometryKey.replace(/^prop\./, '').replace(/\.v1$/, '');
    const label = PROP_LABELS[shortName] || shortName;
    const def = { id, kind: 'prop', name: label + ' ' + (d.objects.filter(o => o.kind === 'prop').length + 1),
      geometry_key: geometryKey, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
      visible: true, color: '#bdbdbd' };
    // 外部建模产物（sculta 场景 GLB）：geometry_key 以 prop.scene. 开头，model_url 指向项目内 GLB
    if (String(def.geometry_key).startsWith('prop.scene.') && def.model_url) {
      def.model_url = '/files/' + def.model_url;
    }
    d.objects.push(def);
    await propMgrRef.current.add(def);
    selectObject(id, 'prop');
    setAssetModal(null);
    sceneRef.current?.render();
  }

  // 添加相机
  function addCamera() {
    const d = docRef.current;
    if ((d.cameras || []).length >= MAX_CAMERAS) {
      toast.error('机位已达上限 ' + MAX_CAMERAS + ' 个，请先删除部分机位'); return;
    }
    pushUndo();
    const id = crypto.randomUUID();
    const def = { id, name: '相机' + (d.cameras.length + 1), orientation_mode: 'look_at',
      position: [3, 2, 5], rotation: [0, 0, 0, 1], focal_length_mm: 50, focus_distance_m: 5,
      aperture_fstop: 0, sensor_height_mm: 24, near: 0.1, far: 100, camera_target: { mode: 'point', point: [0, 1, 0] } };
    d.cameras.push(def);
    camMgrRef.current.add(def);
    camMgrRef.current.setActive(id);
    setSelectedId(id); setSelectedType('camera');
    sceneRef.current?.select(null);
    sceneRef.current?.render();
  }

  // 添加运镜：从当前帧起默认 24 帧，若与同机位已有运镜冲突则挤入相邻空档
  function addMove(cameraId, kind, targetId) {
    pushUndo();
    const d = docRef.current;
    const start = Math.min(currentFrame, Math.max(0, d.duration_frames - 1));
    const range = clampMoveRange(d, cameraId, null, start, start + 24);
    const move = { id: crypto.randomUUID(), kind, camera_id: cameraId,
      start_frame: range.start_frame, end_frame: range.end_frame, target_id: targetId || null };
    // 自由曲线：默认 2 个航点（相机当前位置 → 前方 3m），随后进入曲线点选模式
    if (kind === 'custom') {
      const cam = (d.cameras || []).find(c => c.id === cameraId);
      const p0 = cam?.position || [3, 2, 5];
      move.points = [p0, [p0[0], p0[1], p0[2] - 3]];
      move.motion = 'linear';
      move.target_keys = [];
    }
    d.camera_moves = d.camera_moves || [];
    d.camera_moves.push(move);
    setSelectedMoveId(move.id); setSelectedType('move');
    if (kind === 'custom') beginCurvePick(move.id);
    markDirty();
    setDoc({ ...d }); // 刷新左侧「已添加运镜」列表与底部时间轴运镜条
    syncFrame(currentFrame);
  }

  // ── 自由曲线运镜编辑 ─────────────────────────────────────────
  // 点选模式：在视口点击地面依次添加航点；完成时把航点写回 move.points 并重建曲线预览
  const [curvePick, setCurvePick] = useState(null); // { moveId, points, tempId }
  const curveDownRef = useRef(null);

  function beginCurvePick(moveId) {
    const mv = (docRef.current?.camera_moves || []).find(m => m.id === moveId);
    if (!mv) return;
    setCurvePick({ moveId, points: (mv.points || []).map(p => [...p]), tempId: crypto.randomUUID() });
  }

  // 曲线预览：把 move.points 画成一条青色曲线（复用 PathManager 的 tube 可视化）
  function rebuildCurvePreview(moveId) {
    const d = docRef.current;
    const mv = (d?.camera_moves || []).find(m => m.id === moveId);
    const oldId = `curve-preview-${moveId}`;
    pathMgrRef.current?.remove(oldId);
    if (!mv || !Array.isArray(mv.points) || mv.points.length < 2) { sceneRef.current?.render(); return; }
    const def = { id: oldId, kind: 'waypoints', target_id: mv.camera_id, points: mv.points,
      motion: 'linear', start: mv.points[0], end: mv.points[mv.points.length - 1],
      start_frame: mv.start_frame, end_frame: mv.end_frame };
    pathMgrRef.current?.add(def);
    pathMgrRef.current?.show(oldId, true);
    sceneRef.current?.render();
  }

  // 曲线点选完成后清理临时预览线（正式预览由 rebuildCurvePreview 重建）
  function finishCurvePick() {
    const cp = curvePick;
    if (!cp) return;
    if (cp.points.length < 2) { toast.error('至少点击 2 个航点'); return; }
    pushUndo();
    const d = docRef.current;
    const mv = (d.camera_moves || []).find(m => m.id === cp.moveId);
    if (mv) {
      mv.points = cp.points.map(p => [...p]);
      mv.motion = mv.motion || 'linear';
      if (mv.target_keys && mv.target_keys.length === 0) delete mv.target_keys;
    }
    if (cp.tempId) pathMgrRef.current?.remove(cp.tempId);
    setCurvePick(null);
    rebuildCurvePreview(cp.moveId);
    markDirty();
    setDoc({ ...d });
    syncFrame(currentFrame);
  }

  function cancelCurvePick() {
    if (curvePick?.tempId) pathMgrRef.current?.remove(curvePick.tempId);
    setCurvePick(null);
  }

  // 更新运镜属性（起止帧 / 目标对象 / 参数方向 / 曲线航点 / 运动函数）
  function updateMove(id, patch) {
    const d = docRef.current;
    const mv = (d.camera_moves || []).find(m => m.id === id);
    if (!mv) return;
    pushUndo();
    const next = { ...mv, ...patch };
    // 起止帧边界 + 同机位不重叠：与相邻运镜之间留出可用空档
    const range = clampMoveRange(d, next.camera_id, id, next.start_frame, next.end_frame);
    next.start_frame = range.start_frame;
    next.end_frame = range.end_frame;
    Object.assign(mv, next);
    // 曲线航点变化：重建曲线预览
    if (patch.points || patch.start_frame !== undefined || patch.end_frame !== undefined) {
      rebuildCurvePreview(mv.id);
    }
    // 触发重渲染：MovePanel 的帧 Input 与底部时间轴运镜条才能同步反映新帧区间
    setDoc({ ...docRef.current });
    markDirty();
    syncFrame(currentFrame);
  }

  // 改总帧数（时间轴长度）：钳制 24-720，并同步收缩越界的切镜/运镜/路径帧范围，
  // 避免「运镜到 120 帧但进度条只到 69」这类对不上的情况
  function updateDuration(v) {
    const d = docRef.current;
    const dur = Math.max(24, Math.min(720, Math.round(Number(v) || 96)));
    if (d.duration_frames === dur) return;
    pushUndo();
    d.duration_frames = dur;
    // 切镜：end_frame 收缩到新片尾，end <= frame 的段丢弃
    d.camera_cuts = (d.camera_cuts || [])
      .map(c => { const end = Math.min(c.end_frame ?? dur, dur); return end > c.frame ? { ...c, end_frame: end } : null; })
      .filter(Boolean)
      .sort((a, b) => a.frame - b.frame);
    // 运镜：整体收进 [0, dur]，长度至少 1 帧
    d.camera_moves = (d.camera_moves || []).map(m => {
      const start = Math.max(0, Math.min(m.start_frame, dur - 1));
      const end = Math.max(start + 1, Math.min(m.end_frame, dur));
      return { ...m, start_frame: start, end_frame: end };
    });
    // 行动路径：收进 [0, dur]
    d.motion_paths = (d.motion_paths || []).map(p => ({ ...p,
      start_frame: Math.max(0, Math.min(p.start_frame, dur)),
      end_frame: Math.max(p.start_frame, Math.min(p.end_frame, dur)) }));
    setDoc({ ...d });
    markDirty();
    if (currentFrame > dur) setCurrentFrame(dur);
    syncFrame(Math.min(currentFrame, dur));
  }

  // 时间轴拖动运镜：拖条身平移整段、拖左右端改时长。一次拖动只记一次撤销。
  const moveDragRef = useRef(null);
  function beginMoveDrag(e, mv, mode) {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    setSelectedMoveId(mv.id); setSelectedType('move');
    const d = docRef.current;
    const gap = moveGap(d, mv.camera_id, mv.id, mv.start_frame);
    moveDragRef.current = { id: mv.id, mode, x: e.clientX, captureEl: e.currentTarget,
      start: mv.start_frame, end: mv.end_frame, low: gap.low, high: gap.high, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function applyMoveDrag(e) {
    const drag = moveDragRef.current;
    if (!drag) return;
    const delta = Math.round((e.clientX - drag.x) / FRAME_PX);
    if (!delta && !drag.moved) return;
    if (!drag.moved) { pushUndo(); drag.moved = true; }
    const len = drag.end - drag.start;
    let s = drag.start, en = drag.end;
    if (drag.mode === 'move') {
      s = Math.max(drag.low, Math.min(drag.high - len, drag.start + delta));
      en = s + len;
    } else if (drag.mode === 'start') {
      s = Math.max(drag.low, Math.min(drag.end - 1, drag.start + delta));
    } else {
      en = Math.max(drag.start + 1, Math.min(drag.high, drag.end + delta));
    }
    const d = docRef.current;
    const mv = (d.camera_moves || []).find(m => m.id === drag.id);
    if (!mv || (mv.start_frame === s && mv.end_frame === en)) return;
    mv.start_frame = s; mv.end_frame = en;
    setDoc({ ...d });
    markDirty();
    syncFrame(currentFrame);
  }
  function endMoveDrag(e) {
    const drag = moveDragRef.current;
    if (!drag) return;
    moveDragRef.current = null;
    try {
      if (drag.captureEl?.hasPointerCapture?.(e.pointerId)) drag.captureEl.releasePointerCapture(e.pointerId);
    } catch { /* 指针已释放 */ }
    if (!drag.moved) {
      const mv = (docRef.current?.camera_moves || []).find(m => m.id === drag.id);
      if (mv) syncFrame(mv.start_frame); // 单纯点击：选中并跳到该运镜起点
    }
  }

  // 删除运镜
  function removeMove(id) {
    const d = docRef.current;
    const mv = (d?.camera_moves || []).find(m => m.id === id);
    if (!d || !mv) return;
    pushUndo();
    d.camera_moves = (d.camera_moves || []).filter(m => m.id !== id);
    // 清理曲线预览线；若正在为该运镜点选曲线，同时退出点选并移除临时线，避免残留遮罩
    pathMgrRef.current?.remove(`curve-preview-${id}`);
    if (curvePick?.moveId === id) {
      if (curvePick.tempId) pathMgrRef.current?.remove(curvePick.tempId);
      setCurvePick(null);
    }
    if (selectedMoveId === id) {
      setSelectedMoveId(null);
      // 回到所属机位：右侧切回机位属性，左侧「已添加运镜」列表继续显示剩余运镜
      if ((d.cameras || []).some(c => c.id === mv.camera_id)) {
        setSelectedId(mv.camera_id); setSelectedType('camera'); sceneRef.current?.select(mv.camera_id);
      } else {
        setSelectedId(null); setSelectedType(null); sceneRef.current?.select(null);
      }
    }
    markDirty();
    setDoc({ ...d }); // 显式刷新列表/时间轴/属性面板（不依赖撤销栈 tick 触发重渲染）
    syncFrame(currentFrame);
  }

  // 删除道具
  function deleteProp(id) {
    pushUndo();
    const d = docRef.current;
    d.objects = d.objects.filter(o => o.id !== id);
    propMgrRef.current?.remove(id);
    sceneRef.current?.select(null);
    setSelectedId(null); setSelectedType(null);
    markDirty();
    setDoc({ ...docRef.current });
    sceneRef.current?.render();
  }

  // 删除机位：同时清掉引用它的运镜/切镜，避免悬空引用
  function deleteCamera(id) {
    pushUndo();
    const d = docRef.current;
    d.cameras = (d.cameras || []).filter(c => c.id !== id);
    d.camera_moves = (d.camera_moves || []).filter(m => m.camera_id !== id);
    d.camera_cuts = (d.camera_cuts || []).filter(c => c.camera_id !== id);
    if (d.default_camera_id === id) d.default_camera_id = d.cameras[0]?.id || null;
    camMgrRef.current?.remove(id);
    // 清理该机位运镜的曲线预览线
    for (const pid of [...(pathMgrRef.current?.paths?.keys() || [])]) {
      if (pid.startsWith(`curve-preview-`)) pathMgrRef.current?.remove(pid);
    }
    if (cameraPreview) { sceneRef.current.renderCamera = null; setCameraPreview(false); sceneRef.current.controls.enabled = true; setPreviewCamId(null); }
    if (camMgrRef.current?.gizmoGroup) camMgrRef.current.gizmoGroup.visible = !cameraPreview;
    setSelectedId(null); setSelectedType(null);
    markDirty();
    setDoc({ ...docRef.current });
    sceneRef.current?.render();
  }

  // 路径显示开关：切换时把已有路径的可见性同步到 Manager
  function togglePaths() {
    const next = !showPaths;
    setShowPaths(next);
    for (const id of pathMgrRef.current?.paths?.keys() || []) {
      pathMgrRef.current.show(id, next);
    }
    sceneRef.current?.render();
  }

  // 新建行动路径：绑定一个角色/道具，在 start_frame..end_frame 内沿路径移动
  function addPath({ targetId, kind, start, end, points, motion, startFrame, endFrame }) {
    const d = docRef.current;
    if (!targetId) { toast.error('请先选择要绑定路径的对象'); return; }
    pushUndo();
    const sf = Math.max(0, Math.min(Number(startFrame) || 0, Number(endFrame) || 0));
    const ef = Math.min(d.duration_frames || 96, Math.max(Number(endFrame) || sf + 1, sf + 1));
    const def = { id: crypto.randomUUID(), kind, target_id: targetId,
      motion: ['linear', 'ease_in', 'ease_out', 'ease_in_out'].includes(motion) ? motion : 'linear',
      start_frame: sf, end_frame: ef, start, end };
    if (kind === 'waypoints') def.points = points;
    d.motion_paths = d.motion_paths || [];
    d.motion_paths.push(def);
    pathMgrRef.current?.add(def);
    pathMgrRef.current?.show(def.id, showPaths);
    markDirty();
    syncFrame(currentFrame);
  }

  function removePath(id) {
    pushUndo();
    const d = docRef.current;
    d.motion_paths = (d.motion_paths || []).filter(p => p.id !== id);
    pathMgrRef.current?.remove(id);
    markDirty();
    setDoc({ ...docRef.current }); // 显式刷新列表（不依赖 pushUndo 的副作用）
    sceneRef.current?.render();
  }

  // 更新路径属性（路径详情页编辑后写回）
  function updatePath(id, patch) {
    pushUndo();
    const d = docRef.current;
    const p = (d.motion_paths || []).find(x => x.id === id);
    if (!p) return;
    Object.assign(p, patch);
    // 重建路径线（kind/points/start/end/motion 变了要重新生成几何）
    pathMgrRef.current?.remove(id);
    pathMgrRef.current?.add(p);
    pathMgrRef.current?.show(id, showPaths);
    markDirty();
    setDoc({ ...docRef.current });
    syncFrame(currentFrame);
  }

  // ── 寻路（waypoints）──────────────────────────────────────────
  // 弹窗选好对象/运动函数后进入场景点选模式：点击地面依次添加路径点，
  // ≥2 个后「完成」生成 waypoints 行动路径；「取消」丢弃临时预览线。
  const [pathPick, setPathPick] = useState(null); // { targetId, motion, points, startFrame, endFrame, tempId }
  const pickDownRef = useRef(null);

  useEffect(() => {
    if (!pathPick) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onDown = (e) => { pickDownRef.current = [e.clientX, e.clientY]; };
    const onClick = (e) => {
      const down = pickDownRef.current;
      pickDownRef.current = null;
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return; // 拖拽转视角不算拾取
      const scene = sceneRef.current;
      const rect = canvas.getBoundingClientRect();
      const ndcX = (e.clientX - rect.left) / rect.width * 2 - 1;
      const ndcY = -((e.clientY - rect.top) / rect.height * 2 - 1);
      const hit = scene?.pickGround?.(ndcX, ndcY, 0);
      if (!hit) return;
      const points = [...pathPick.points, hit];
      pathMgrRef.current?.remove(pathPick.tempId);
      const def = { id: pathPick.tempId, kind: 'waypoints', target_id: pathPick.targetId, points,
        motion: pathPick.motion, start: points[0], end: points[points.length - 1],
        start_frame: pathPick.startFrame, end_frame: pathPick.endFrame };
      pathMgrRef.current?.add(def);
      pathMgrRef.current?.show(pathPick.tempId, true);
      setPathPick({ ...pathPick, points });
      scene.render();
    };
    canvas.addEventListener('mousedown', onDown);
    canvas.addEventListener('click', onClick);
    return () => { canvas.removeEventListener('mousedown', onDown); canvas.removeEventListener('click', onClick); };
  }, [pathPick]);

  // ── 视口拖拽移动角色/道具 ─────────────────────────────────────
  // 在对象上按下左键即抓取（capture 阶段拦截，避免 OrbitControls 同时转视角），
  // 拖动时对象跟随鼠标在地面平面（y=0）上移动，y 保持不变；空白处按下仍是旋转视角。
  const dragRef = useRef(null); // { id, kind, moved }
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ndcOf = (e) => {
      const rect = canvas.getBoundingClientRect();
      return [(e.clientX - rect.left) / rect.width * 2 - 1, -((e.clientY - rect.top) / rect.height * 2 - 1)];
    };
    const onDown = (e) => {
      if (e.button !== 0 || pathPick || playing || cameraPreview) return;
      const scene = sceneRef.current;
      if (!scene) return;
      const [ndcX, ndcY] = ndcOf(e);
      // 先拾取角色/道具，再拾取机位 gizmo
      let id = scene.pickObject?.(ndcX, ndcY);
      let kind = null, def = null;
      if (id) {
        def = (docRef.current?.objects || []).find(o => o.id === id);
        if (def && (def.kind === 'actor' || def.kind === 'prop')) kind = def.kind;
        else { id = null; def = null; }
      }
      if (!id) {
        const camId = camMgrRef.current?.pickCamera?.(ndcX, ndcY);
        if (camId) {
          def = (docRef.current?.cameras || []).find(c => c.id === camId);
          if (def) { id = camId; kind = 'camera'; }
        }
      }
      if (!id) return; // 空白处：交给 OrbitControls 旋转
      e.stopImmediatePropagation(); // 抓到对象：阻止 OrbitControls 启动旋转
      scene.controls.enabled = false;
      // 机位在自身高度的水平面上拖动（保持高度不变）；角色/道具贴地面拖动
      const planeY = kind === 'camera' ? (Array.isArray(def.position) ? def.position[1] : 2) : 0;
      dragRef.current = {
        id, kind, moved: false, planeY,
        startClientY: e.clientY, // Ctrl+拖拽垂直移动用：起始鼠标 Y 与对象 Y
        startY: Array.isArray(def.position) ? (def.position[1] ?? 0) : 0,
      };
      selectObject(id, kind); // 拖拽同时选中，右侧属性面板跟着切
    };
    const onMove = (e) => {
      const drag = dragRef.current;
      if (!drag) return;
      const scene = sceneRef.current;
      // Ctrl/⌘ + 拖拽：垂直移动（鼠标上移 = 抬高），不改 X/Z；普通拖拽：在水平面移动，不改高度
      const vertical = e.ctrlKey || e.metaKey;
      let hit = null;
      if (!vertical) {
        const [ndcX, ndcY] = ndcOf(e);
        hit = scene?.pickGround?.(ndcX, ndcY, drag.planeY ?? 0);
        if (!hit) return;
      }
      if (!drag.moved) { drag.moved = true; pushUndo(); } // 真正拖动才记一步撤销
      const d = docRef.current;
      const dy = (drag.startClientY - e.clientY) * 0.02; // 每像素约 2cm
      if (drag.kind === 'camera') {
        const cam = (d?.cameras || []).find(c => c.id === drag.id);
        if (!cam) return;
        const cur = Array.isArray(cam.position) ? cam.position : [0, 2, 0];
        cam.position = vertical ? [cur[0], drag.startY + dy, cur[2]] : [hit[0], cur[1], hit[2]];
        camMgrRef.current?.setPosition?.(drag.id, cam.position);
      } else {
        const obj = (d?.objects || []).find(o => o.id === drag.id);
        if (!obj) return;
        const cur = Array.isArray(obj.position) ? obj.position : [0, 0, 0];
        obj.position = vertical ? [cur[0], drag.startY + dy, cur[2]] : [hit[0], cur[1], hit[2]];
        if (drag.kind === 'actor') actorMgrRef.current?.setPosition(drag.id, obj.position);
        else propMgrRef.current?.setPosition(drag.id, obj.position);
      }
      markDirty();
      scene.render();
    };
    const onUp = () => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      const scene = sceneRef.current;
      if (scene) scene.controls.enabled = true;
      if (drag.moved) setDoc({ ...docRef.current }); // 刷新右侧属性面板的位置输入框
    };
    canvas.addEventListener('pointerdown', onDown, true);
    canvas.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      canvas.removeEventListener('pointerdown', onDown, true);
      canvas.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [pathPick, playing, cameraPreview]);

  function finishPathPick() {
    const pp = pathPick;
    if (!pp || pp.points.length < 2) { toast.error('至少点击 2 个路径点'); return; }
    pathMgrRef.current?.remove(pp.tempId);
    addPath({ targetId: pp.targetId, kind: 'waypoints', points: pp.points, motion: pp.motion,
      startFrame: pp.startFrame, endFrame: pp.endFrame });
    setPathPick(null);
    setLeftTab('paths'); // 完成后回到路径管理页
  }

  function cancelPathPick() {
    if (pathPick?.tempId) pathMgrRef.current?.remove(pathPick.tempId);
    setPathPick(null);
  }

  // 曲线点选：视口点击地面添加航点（与寻路点选同样的交互）
  useEffect(() => {
    if (!curvePick) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onDown = (e) => { curveDownRef.current = [e.clientX, e.clientY]; };
    const onClick = (e) => {
      const down = curveDownRef.current;
      curveDownRef.current = null;
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return; // 拖拽转视角不算拾取
      const scene = sceneRef.current;
      const rect = canvas.getBoundingClientRect();
      const ndcX = (e.clientX - rect.left) / rect.width * 2 - 1;
      const ndcY = -((e.clientY - rect.top) / rect.height * 2 - 1);
      const hit = scene?.pickGround?.(ndcX, ndcY, 0);
      if (!hit) return;
      const points = [...curvePick.points, hit];
      // 实时预览：移除旧临时线，画新线
      pathMgrRef.current?.remove(curvePick.tempId);
      const def = { id: curvePick.tempId, kind: 'waypoints', target_id: 'curve-pick', points,
        motion: 'linear', start: points[0], end: points[points.length - 1],
        start_frame: 0, end_frame: 0 };
      pathMgrRef.current?.add(def);
      pathMgrRef.current?.show(curvePick.tempId, true);
      setCurvePick({ ...curvePick, points });
      scene.render();
    };
    canvas.addEventListener('mousedown', onDown);
    canvas.addEventListener('click', onClick);
    return () => { canvas.removeEventListener('mousedown', onDown); canvas.removeEventListener('click', onClick); };
  }, [curvePick]);

  // 画布点选 3D 物品（角色/道具）→ 选中并挂上 XYZ 位移拖动框；
  // 路径/曲线点选与机位预览时停用，拖拽转视角（位移 > 5px）不算点选。
  useEffect(() => {
    if (pathPick || curvePick || cameraPreview) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let down = null;
    const onDown = (e) => { down = [e.clientX, e.clientY]; };
    const onClick = (e) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) { down = null; return; }
      down = null;
      const scene = sceneRef.current;
      if (!scene || scene.wasTransformDragging?.()) return;
      const rect = canvas.getBoundingClientRect();
      const ndcX = (e.clientX - rect.left) / rect.width * 2 - 1;
      const ndcY = -((e.clientY - rect.top) / rect.height * 2 - 1);
      const id = scene.pickObject?.(ndcX, ndcY);
      if (!id) return;
      const obj = (docRef.current?.objects || []).find(o => o.id === id);
      if (obj) {
        if (obj.kind === 'actor' || obj.kind === 'prop') setLeftTab(obj.kind === 'actor' ? 'actors' : 'props');
        selectObject(obj.id, obj.kind);
      }
    };
    canvas.addEventListener('mousedown', onDown);
    canvas.addEventListener('click', onClick);
    return () => { canvas.removeEventListener('mousedown', onDown); canvas.removeEventListener('click', onClick); };
  }, [pathPick, curvePick, cameraPreview]);

  // 打开分镜参考帧清单：每个切镜给一帧（导出/预演抽帧用）
  function openShotRefs() {
    (async () => {
      const { documentToShotRefs } = await import('../../lib/director/shot-bridge.js');
      setShotRefs(documentToShotRefs(docRef.current));
      setShotRefsOpen(true);
    })();
  }

  // 「从分镜生成」弹框：打开时加载 infinite 项目列表，选择项目后列出其分镜供勾选
  // 两步流程：step='shot' 选来源项目/章节/分镜（单选）→ step='mode' 选择生成模式（全景/模型道具）
  function openShotPicker() {
    setShotPicker({ projectId: '', projects: [], shots: [], chapters: [], chapter: '', selected: new Set(), loading: false, step: 'shot', mode: null });
    api.get('/api/projects?type=agent&pageSize=100')
      .then(r => setShotPicker(p => (p ? { ...p, projects: r?.items || [] } : p)))
      .catch(() => {});
  }

  // 弹框内切换来源项目：加载该项目的分镜 + 章节（按章节过滤）
  async function loadPickerShots(pid) {
    setShotPicker(p => ({ ...p, projectId: pid, shots: [], chapters: [], chapter: '', loading: true, selected: new Set(), step: 'shot', mode: null }));
    if (!pid) return;
    try {
      const [shots, chs] = await Promise.all([
        api.get('/api/projects/' + pid + '/shots'),
        api.get('/api/projects/' + pid + '/chapters'),
      ]);
      setShotPicker(p => ({ ...p, shots: Array.isArray(shots) ? shots : [], chapters: Array.isArray(chs) ? chs : [], loading: false }));
    } catch {
      setShotPicker(p => ({ ...p, loading: false }));
    }
  }

  // 选择章节：切换章节后清空已选分镜（一次只选一镜）
  function pickerSelectChapter(key) {
    setShotPicker(p => (p ? { ...p, chapter: key, selected: new Set(), step: 'shot', mode: null } : p));
  }

  // 单选分镜：点已选中的则取消选择，否则切换到该分镜
  function selectPickerShot(id) {
    setShotPicker(p => {
      if (!p) return p;
      const next = new Set(p.selected);
      if (next.size === 1 && next.has(id)) next.clear();
      else { next.clear(); next.add(id); }
      return { ...p, selected: next };
    });
  }

  // 弹框步骤切换：选完分镜 → 进入模式选择（默认模型道具模式）
  function pickerGoMode() {
    setShotPicker(p => {
      if (!p || !p.selected?.size) return p;
      return { ...p, step: 'mode', mode: p.mode || 'model' };
    });
  }
  function pickerBackToShots() {
    setShotPicker(p => (p ? { ...p, step: 'shot' } : p));
  }
  function pickerSetMode(mode) {
    setShotPicker(p => (p ? { ...p, mode } : p));
  }

  // 全景朝向：让全景图中心（场景参考图正前方）对准默认机位的视线方向（水平面）
  function panoramaYawForDocument(d) {
    const cams = d?.cameras || [];
    const cam = cams.find(c => c.id === d.default_camera_id) || cams[0];
    if (!cam?.position) return null;
    let target = null;
    const t = cam.camera_target;
    if (t?.mode === 'point' && Array.isArray(t.point)) target = t.point;
    else if (t?.mode === 'object' && t.target_id) {
      const o = (d.objects || []).find(o => o.id === t.target_id);
      target = o?.position || null;
    }
    if (!target) target = [0, 1, 0];
    const dx = target[0] - cam.position[0];
    const dz = target[2] - cam.position[2];
    if (Math.hypot(dx, dz) < 1e-4) return null;
    return Math.atan2(-dz, dx);
  }

  // 全景模式编辑器取景：把轨道相机移到人物群眼睛高度、约 3 米处（朝向沿用默认机位方向）
  function framePanoramaView(d) {
    const s = sceneRef.current;
    if (!s || !d?.panorama?.panorama) return;
    const actors = (d.objects || []).filter(o => o.kind === 'actor' && o.visible !== false);
    if (!actors.length) return;
    const cx = actors.reduce((sum, o) => sum + (o.position?.[0] || 0), 0) / actors.length;
    const cz = actors.reduce((sum, o) => sum + (o.position?.[2] || 0), 0) / actors.length;
    // 取景方向优先站到角色正面（角色默认朝 +Z，按 rotation 四元数算前进方向），再退回默认机位方向
    let dir = null;
    let fx = 0, fz = 0;
    for (const o of actors) {
      const [qx, qy, qz, qw] = Array.isArray(o.rotation) ? o.rotation : [0, 0, 0, 1];
      fx += 2 * (qx * qz + qw * qy);
      fz += 1 - 2 * (qx * qx + qy * qy);
    }
    if (Math.hypot(fx, fz) > 0.2) dir = [fx, fz];
    if (!dir) {
      const cams = d.cameras || [];
      const cam = cams.find(c => c.id === d.default_camera_id) || cams[0];
      if (cam?.position) {
        const dx = cam.position[0] - cx, dz = cam.position[2] - cz;
        if (Math.hypot(dx, dz) > 0.2) dir = [dx, dz];
      }
    }
    s.frameActorsForPanorama(actors.map(o => ({ position: o.position || [0, 0, 0] })), dir);
  }

  // 从分镜审查数据自动搭建场景：只导入勾选的分镜（角色/道具资产 + 机位景别 + 运镜描述）
  // mode='model'（模型道具模式）：服务端经 sculta 识图建模（GLB）注入文档（prop.scene.* 道具）
  // mode='panorama'（场景图全景模式）：不建白模场景；导入后再用场景图生成 360° 全景图当环境背景 + 白模人物
  async function confirmShotImport() {
    const p = shotPicker;
    if (!p?.projectId) { toast.error('请先选择来源项目'); return; }
    if (!p.selected.size) { toast.error('请先选择一个分镜'); return; }
    const mode = p.mode || 'model';
    if (importing) return;
    setImporting(true);
    try {
      // 「使用高斯场景」先按全景模式生成文档与全景图，再现场重建并加载 3D 高斯
      const apiMode = mode === 'gaussian' ? 'panorama' : mode;
      const qs = new URLSearchParams({ projectId: p.projectId, shotIds: [...p.selected].join(','), mode: apiMode });
      if (p.chapter) qs.set('chapter', p.chapter);
      const res = await api.get('/api/director/import-shots?' + qs.toString());
      const d = res?.document;
      if (!d) throw new Error(res?.error || '生成失败');
      // 场景建模产物：model_url 加 /files/ 前缀供浏览器加载
      for (const o of d.objects || []) {
        if (o.kind === 'prop' && o.model_url && !String(o.model_url).startsWith('/')) {
          o.model_url = '/files/' + o.model_url;
        }
      }
      pushUndo();
      await applyDocument(d);
      markDirty();
      setShotPicker(null);

      if (apiMode !== 'panorama') {
        const sm = res?.meta?.scene_models;
        toast.success(sm?.length ? `已导入分镜，场景建模 ${sm.length} 个：${sm.join('、')}` : '已从分镜生成场景');
        // 导入即落盘：自动保存工程，避免「未保存修改」提示一直挂着（用户后续手动编辑仍会触发）
        try { await saveProject(); } catch { /* 保存失败不阻塞导入结果 */ }
        return;
      }

      // ── 使用高斯场景：直接用分镜场景参考图重建精简 3D 高斯，跳过 360° 全景生成 ──
      if (mode === 'gaussian') {
        const scene = (res?.meta?.scene_assets || [])[0];
        if (!scene?.image_path) {
          toast.error('所选分镜没有场景参考图，无法直接生成高斯场景');
          return;
        }
        const imageUrl = '/files/projects/' + p.projectId + '/'
          + String(scene.image_path).split('/').map(encodeURIComponent).join('/');
        toast.info(`已导入分镜，正在按场景参考图「${scene.name || '场景'}」直接生成 3D 高斯场景…`);
        await generateAndLoadGaussian({ imageUrl });
        try { await saveProject(); } catch { /* 保存失败不阻塞导入结果 */ }
        return;
      }

      // ── 场景图全景模式：用分镜场景图生成 360° 全景图（Qwen 2.1 Pano360 LoRA），生成完自动应用为环境背景 ──
      const scenes = res?.meta?.scene_assets || [];
      const scene = scenes[0];
      if (!scene) {
        toast.error('已导入白模人物与机位，但所选分镜没有带图的场景资产，无法生成场景全景图');
        try { await saveProject(); } catch { /* ignore */ }
        return;
      }
      toast.info(`已导入分镜，正在用场景图「${scene.name || '场景'}」生成 360° 全景图，请稍候…`);
      setPanoBusy(true);
      try {
        const pano = await api.post('/api/director/panorama', { projectId: p.projectId, assetId: scene.id });
        const rel = String(pano?.panorama || '');
        if (!rel) throw new Error('全景接口未返回全景图路径');
        const url = rel.startsWith('/') ? rel : '/files/' + rel;
        const cur = docRef.current || d;
        const nd = {
          ...cur,
          panorama: {
            assetId: pano?.assetId || scene.id,
            name: pano?.name || scene.name || '场景',
            panorama: url,
            width: pano?.width || 2048,
            height: pano?.height || 1024,
            description: pano?.description || '',
            ...(Number.isFinite(panoramaYawForDocument(cur)) ? { yaw: panoramaYawForDocument(cur) } : {}),
          },
        };
        await applyDocument(nd);
        framePanoramaView(nd);
        markDirty();
        await saveProject();
        toast.success('场景 360° 全景图已生成并应用，白模人物已放入场景');
      } catch (e) {
        toast.error('场景全景图生成失败：' + e.message + '（已保留导入的白模人物与机位）');
        try { await saveProject(); } catch { /* ignore */ }
      } finally {
        setPanoBusy(false);
      }
    } catch (e) {
      toast.error('从分镜生成失败：' + e.message);
    } finally {
      setImporting(false);
    }
  }

  // AI 助手：一句话生成/修改场景
  async function sendAiMessage(text) {
    const msg = String(text || '').trim();
    if (!msg || aiBusy) return;
    const history = aiMessages.slice(-8);
    setAiMessages(m => [...m, { role: 'user', content: msg }]);
    setAiInput('');
    setAiBusy(true);
    try {
      const res = await api.post('/api/director/chat', {
        message: msg, document: snapshotScene(), history,
      });
      if (res?.document) {
        pushUndo();
        await applyDocument(res.document);
        markDirty();
      }
      setAiMessages(m => [...m, { role: 'assistant', content: res?.reply || '已完成' }]);
    } catch (e) {
      setAiMessages(m => [...m, { role: 'assistant', content: '失败：' + (e.message || '未知错误') }]);
    } finally {
      setAiBusy(false);
    }
  }

  // 播放控制
  function togglePlay() {
    if (playing) { sceneRef.current?.pause(); setPlaying(false); }
    else { sceneRef.current?.play(); setPlaying(true); }
  }

  // 时间轴拖动
  function onFrameChange(frame) {
    syncFrame(frame);
  }

  // 时间轴快捷记录关键帧：当前选中对象按类型记（角色=姿态 / 道具=位置 / 相机=焦距）
  function recordCurrentKeyframe() {
    if (!selectedId) { toast.error('先在时间轴左侧选中一个角色/道具/相机'); return; }
    if (selectedType === 'actor' && selectedActor) recordKey(selectedId, 'pose', { ...selectedActor.def.pose });
    else if (selectedType === 'prop' && selectedProp) { const p = selectedProp.model.position; recordKey(selectedId, 'position', [p.x, p.y, p.z]); }
    else if (selectedType === 'camera' && selectedCam) recordKey(selectedId, 'focal_length_mm', selectedCam.focal_length_mm || 50);
    else toast.error('当前对象不支持记录关键帧');
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // 机位预览：用选中机位（而非导演视角）渲染视口；多相机可切换预览
  // force 用于加载 demo 时强制进入/退出，避免闭包里拿到旧 state
  function toggleCameraPreview(force) {
    const scene = sceneRef.current;
    if (!scene) return;
    const next = typeof force === 'boolean' ? force : !cameraPreview;
    let camDef = null;
    if (next) {
      // 进入预览：优先用 previewCamId（强制进入时忽略旧选择），其次激活机位，再次第一个机位
      camDef = force === true ? null : (previewCamId ? camMgrRef.current?.get(previewCamId) : null);
      if (!camDef) camDef = camMgrRef.current?.activeCamera;
      if (!camDef) camDef = camMgrRef.current?.all()?.[0];
      if (camDef) setPreviewCamId(camDef.id);
      // 预览模式下隐藏相机 gizmo（相机不该看到自己的视场锥挡住画面）
      if (camMgrRef.current?.gizmoGroup) camMgrRef.current.gizmoGroup.visible = false;
      // 隐藏选中高亮（编辑辅助不进预览画面）
      scene.setSelectionVisible(false);
      // 隐藏曲线预览线（编辑辅助不进预览画面）
      for (const pid of [...(pathMgrRef.current?.paths?.keys() || [])]) {
        if (pid.startsWith('curve-preview-')) pathMgrRef.current?.show(pid, false);
      }
    } else {
      setPreviewCamId(null);
      if (camMgrRef.current?.gizmoGroup) camMgrRef.current.gizmoGroup.visible = true;
      scene.setSelectionVisible(true);
      // 恢复曲线预览线
      for (const pid of [...(pathMgrRef.current?.paths?.keys() || [])]) {
        if (pid.startsWith('curve-preview-')) pathMgrRef.current?.show(pid, true);
      }
    }
    // 预览模式：渲染机位真实视角，禁用轨道控制（拖动导演相机对预览无意义）
    const cam = next ? camDef?._three || null : null;
    scene.renderCamera = cam;
    scene.controls.enabled = !next;
    if (cam && canvasRef.current) {
      cam.aspect = canvasRef.current.clientWidth / Math.max(1, canvasRef.current.clientHeight);
      cam.updateProjectionMatrix();
    }
    setCameraPreview(next);
    scene.render();
  }

  // 预览中切换相机
  function switchPreviewCam(id) {
    setPreviewCamId(id);
    const scene = sceneRef.current;
    if (!scene) return;
    const cam = camMgrRef.current?.get(id)?._three || null;
    scene.renderCamera = cam;
    if (cam && canvasRef.current) {
      cam.aspect = canvasRef.current.clientWidth / Math.max(1, canvasRef.current.clientHeight);
      cam.updateProjectionMatrix();
    }
    scene.render();
  }

  // 导出分镜帧（记入导出版本历史）：frameOverride 指定时先同步到该帧再导出，缺省用当前帧
  async function exportFrame(frameOverride) {
    const scene = sceneRef.current;
    const frame = Number.isFinite(frameOverride) ? frameOverride : currentFrame;
    if (frame !== currentFrame) syncFrame(frame);
    // 导出自动进入机位预览：画面 = 导演台机位视角（切镜跟随），导出完自动退出
    const autoPreview = !cameraPreview;
    if (autoPreview) toggleCameraPreview(true);
    // getCamera：导出每帧前动态取当前机位——切镜后 active/renderCamera 会变，
    // 未开机位预览时回退到激活机位（导出应跟随镜头段，而非编辑视角）
    const exporter = new Exporter(scene.renderer, scene.scene, scene.renderCamera || scene.camera,
      () => scene.renderCamera || camMgrRef.current?.activeCamera?._three || scene.camera);
    const depth = exportMode === 'depth';
    const gizmos = camMgrRef.current?.gizmoGroup;
    let blob = null;
    if (gizmos) gizmos.visible = false; // 导出成品不出现相机模型/视场锥
    try {
      blob = await exporter.exportFrame(frame, RESOLUTIONS[exportRes]?.[exportRatio], depth);
    } finally {
      if (autoPreview) toggleCameraPreview(false); // 自动进入的预览，导出后退出
      if (gizmos) gizmos.visible = !cameraPreview;
    }
    const d = docRef.current;
    d.exports = d.exports || [];
    const n = d.exports.length + 1;
    d.exports.push({ kind: 'still', frame, savedAt: new Date().toISOString(), name: `分镜帧 v${n}（${exportRes}·${exportRatio}·${depth ? 'depth' : '常规'}）` });
    markDirty();
    downloadBlob(blob, `shot_${frame}-v${n}-${exportRes}-${exportRatio}-${depth ? 'depth' : 'color'}.png`);
  }

  // 导出工程 JSON
  function exportProject() {
    const d = docRef.current;
    if (!d) return;
    downloadBlob(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }), 'director-project.json');
  }

  // 服务端转码：浏览器 MediaRecorder 录到的可能是 webm/vp9（Chromium 系没有 H.264 编码器，
  // 「video/mp4」也只是 VP9 套壳，播放器认不出成 webm）。上传服务端 ffmpeg 统一转真 H.264 MP4。
  async function convertPreviewToMp4(blob, fps) {
    setExportProgress('转码 MP4…');
    const res = await fetch('/api/director/convert-video?fps=' + encodeURIComponent(fps || 24), {
      method: 'POST',
      body: blob,
      headers: { 'Content-Type': blob?.type || 'video/webm' },
    });
    if (!res.ok) throw new Error('服务端转码失败（HTTP ' + res.status + '）');
    return await res.blob();
  }

  // 导出预演视频：按导出帧率抽样场景帧（场景 24fps、导出 12fps → 每 2 帧取 1 帧），MediaRecorder 录制
  // fpsOverride: 导出帧率（帧/秒），缺省 12
  async function exportPreviewVideo(fpsOverride = 12) {
    if (exportingVideo) return;
    const scene = sceneRef.current;
    const d = docRef.current;
    if (!scene || !d) return;
    if (playing) togglePlay(); // 先暂停播放，避免动画循环与导出争抢渲染
    // 导出自动进入机位预览：画面 = 导演台机位视角（切镜跟随），导出完自动退出
    const autoPreview = !cameraPreview;
    if (autoPreview) toggleCameraPreview(true);
    const fps = Number(fpsOverride) || 6;
    const sceneFps = d.fps || 24;
    const total = Math.max(1, Math.ceil((d.duration_frames || 96) / (sceneFps / fps)));
    setExportingVideo(true);
    setExportProgress('0/' + total);
    scene.setSelectionVisible(false); // 导出成品不带选中高亮
    const gizmos = camMgrRef.current?.gizmoGroup;
    if (gizmos) gizmos.visible = false; // 导出成品不出现相机模型/视场锥
    try {
      const exporter = new Exporter(scene.renderer, scene.scene, scene.renderCamera || scene.camera,
        () => scene.renderCamera || camMgrRef.current?.activeCamera?._three || scene.camera);
      const depth = exportMode === 'depth';
      const res = RESOLUTIONS[exportRes]?.[exportRatio];
      const raw = depth
        ? await exporter.exportDepthPreview(d, fps,
            (f, total) => setExportProgress(f + '/' + total),
            (f) => syncFrame(f, true),
            res)
        : await exporter.exportPreview(d, fps,
            (f, total) => setExportProgress(f + '/' + total),
            (f) => syncFrame(f, true),
            res);
      // 浏览器录的可能是 webm/vp9：统一服务端转码为真 H.264 MP4 再下载（带导出 fps 修正元数据）
      const mp4Blob = await convertPreviewToMp4(raw, fps);
      d.exports = d.exports || [];
      const n = d.exports.length + 1;
      const fpsTag = fps + 'fps';
      d.exports.push({ kind: 'preview', frame: 0, savedAt: new Date().toISOString(), name: `预演 v${n}（${exportRes}·${exportRatio}·${fpsTag}·${depth ? 'depth' : '常规'}）` });
      markDirty();
      downloadBlob(mp4Blob, `director-preview-v${n}-${exportRes}-${exportRatio}-${fpsTag}-${depth ? 'depth' : 'color'}.mp4`);
    } catch (e) {
      toast.error('导出失败：' + e.message);
    } finally {
      scene.setSelectionVisible(!cameraPreview); // 预览开着则保持隐藏
      if (gizmos) gizmos.visible = !cameraPreview; // 恢复相机 gizmo（预览开着则保持隐藏）
      if (autoPreview) toggleCameraPreview(false); // 自动进入的预览，导出后退出
      setExportingVideo(false);
      setExportProgress('');
    }
  }

  // 工程 demo：加载预设场景
  const [demoOpen, setDemoOpen] = useState(false);
  // 导出 / 历史下拉
  const [exportOpen, setExportOpen] = useState(false);
  async function loadDemo(kind) {
    setDemoOpen(false);
    const { demoTwoPerson, demoMeeting, demoWaypoints, demoYoga, demoCameraPath } = await import('../../lib/director/demos.js');
    const d = kind === 'two' ? demoTwoPerson()
      : kind === 'waypoints' ? demoWaypoints()
      : kind === 'yoga' ? demoYoga()
      : kind === 'camerapath' ? demoCameraPath()
      : demoMeeting();
    pushUndo();
    setPlaying(false);
    sceneRef.current?.pause();
    await applyDocument(d);
    // 加载 demo 不强制进入机位预览（由用户自己点）；若之前开着预览，退出以免 renderCamera 指向旧机位
    if (cameraPreview) toggleCameraPreview(false);
    syncFrame(0);
    markDirty();
  }
  useEffect(() => {
    if (!demoOpen && !exportOpen) return;
    const handler = (e) => {
      if (!e.target.closest('.demo-dropdown')) { setDemoOpen(false); setExportOpen(false); }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [demoOpen, exportOpen]);

  // 角色/道具被挪动后，让注视它的机位跟着平移并刷新相机/gizmo，保持原取景关系
  function syncCamsWithObject(id, delta) {
    const mgr = camMgrRef.current;
    if (!mgr || !id || !delta) return;
    const moved = shiftCamsWithObject(mgr.all(), id, delta);
    if (!moved.length) return;
    const scene = sceneRef.current;
    const fr = scene?.currentFrame || 0;
    // 与 syncFrame 一致：当前帧有运镜时按运镜副本应用，避免拖动途中把预览打回机位基准位姿
    const d = docRef.current;
    const { resolveMoves } = classesRef.current || {};
    const resolved = resolveMoves && d
      ? resolveMoves(d.camera_moves || [], d.cameras || [], d.objects || [], d.duration_frames || 96) : [];
    for (const cam of moved) {
      const move = resolved.find(m => m.camera_id === cam.id && fr >= m.start_frame && fr <= m.end_frame);
      if (move) {
        const tmp = { ...cam };
        mgr.applyMove(tmp, fr, move);
        mgr._apply(tmp, fr);
      } else {
        mgr._apply(cam, fr);
      }
    }
    scene?.requestRender?.();
  }

  // 选中对象（挂到角色骨骼的道具由 mountSync 每帧覆盖位置，不挂位移拖动框；缩放滑块仍可用）
  function selectObject(id, type) {
    setSelectedId(id); setSelectedType(type);
    const mp = type === 'prop' ? propMgrRef.current?.get(id) : null;
    sceneRef.current?.select(id, { allowGizmo: !mp?.def?.mount });
  }

  // ── 场景（灯光 / 画幅）──
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const markDirty = useCallback(() => { dirtyRef.current = true; setDirty(true); }, []);
  const clearDirty = useCallback(() => { dirtyRef.current = false; setDirty(false); }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportsOpen, setExportsOpen] = useState(false);
  const [search, setSearch] = useState('');

  // 未保存时拦截关闭/刷新 + Ctrl+Z 撤销 / Ctrl+Shift+Z 重做
  useEffect(() => {
    const handler = (e) => { if (dirtyRef.current) { e.preventDefault(); e.returnValue = ''; } };
    const keyHandler = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
      // 输入框内不劫持（让浏览器自己的文本撤销生效）
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
    };
    window.addEventListener('beforeunload', handler);
    window.addEventListener('keydown', keyHandler);
    return () => { window.removeEventListener('beforeunload', handler); window.removeEventListener('keydown', keyHandler); };
  }, []);

  function updateLighting(patch) {
    pushUndo();
    const d = docRef.current;
    if (!d) return;
    const clean = {};
    for (const [k, v] of Object.entries(patch)) clean[k] = typeof v === 'number' ? v : Number(v);
    d.lighting = { ...d.lighting, ...clean };
    sceneRef.current?.applyLighting(d.lighting);
    markDirty();
  }

  const ASPECT_PRESETS = { '16:9': [1920, 1080], '4:3': [1440, 1080], '1:1': [1080, 1080], '9:16': [1080, 1920] };
  function setAspect(mode) {
    pushUndo();
    const d = docRef.current;
    if (!d) return;
    d.output.aspect_mode = mode;
    const res = ASPECT_PRESETS[mode];
    if (res) { d.output.width = res[0]; d.output.height = res[1]; }
    markDirty();
  }
  function swapOrientation(orient) {
    pushUndo();
    const d = docRef.current;
    if (!d) return;
    const w = d.output.width, h = d.output.height;
    if (orient === 'landscape' && h > w) { d.output.width = h; d.output.height = w; }
    if (orient === 'portrait' && w > h) { d.output.width = h; d.output.height = w; }
    d.output.aspect_mode = 'auto';
    markDirty();
  }

  // ── 关键帧轨道 ──
  function rebuildTimeline() {
    const { TimelineManager } = classesRef.current || {};
    if (!TimelineManager) return;
    timelineRef.current = new TimelineManager(docRef.current);
  }
  // 记录关键帧：value 为该属性当前生效值；同帧覆盖，轨道按 frame 排序
  function recordKey(targetId, property, value) {
    pushUndo();
    const d = docRef.current;
    if (!d) return;
    d.tracks = d.tracks || [];
    const track = d.tracks.find(t => t.target_id === targetId && t.property === property);
    if (track) {
      const idx = track.keys.findIndex(k => k.frame === currentFrame);
      if (idx >= 0) track.keys[idx].value = value;
      else { track.keys.push({ frame: currentFrame, value, easing: track.keys[0]?.easing || 'linear' }); track.keys.sort((a, b) => a.frame - b.frame); }
    } else {
      d.tracks.push({ id: crypto.randomUUID(), target_id: targetId, property, keys: [{ frame: currentFrame, value, easing: 'linear' }] });
    }
    console.log('[kf] recorded', { targetId, property, tracks: d.tracks.length, currentFrame });
    rebuildTimeline();
    markDirty();
    syncFrame(currentFrame);
  }
  function removeTrack(targetId, property) {
    pushUndo();
    const d = docRef.current;
    if (!d) return;
    d.tracks = (d.tracks || []).filter(t => !(t.target_id === targetId && t.property === property));
    rebuildTimeline(); markDirty(); syncFrame(currentFrame);
  }
  function removeKey(targetId, property, frame) {
    pushUndo();
    const d = docRef.current;
    if (!d) return;
    const track = (d.tracks || []).find(t => t.target_id === targetId && t.property === property);
    if (!track) return;
    track.keys = track.keys.filter(k => k.frame !== frame);
    if (track.keys.length === 0) d.tracks = d.tracks.filter(t => t !== track);
    rebuildTimeline(); markDirty(); syncFrame(currentFrame);
  }
  function setTrackEasing(targetId, property, easing) {
    pushUndo();
    const d = docRef.current;
    if (!d) return;
    const track = (d.tracks || []).find(t => t.target_id === targetId && t.property === property);
    if (!track) return;
    track.keys.forEach(k => k.easing = easing);
    rebuildTimeline(); markDirty();
  }

  // ── 镜头段（自动切镜）：段内只启用该机位，段外自动回主镜头 ──
  function addCut() {
    const d = docRef.current;
    if (!d || currentFrame < 1) return;
    const segs = cutSegments(d);
    if (segs.some(c => currentFrame >= c.frame && currentFrame < c.end_frame)) return; // 同一时间只容一个镜头段
    pushUndo();
    // 新段默认切到非主镜头的机位，段外由 default_camera_id 自动兜底
    const camId = (d.cameras || []).find(c => c.id !== d.default_camera_id)?.id
      || camMgrRef.current?.activeCamera?.id || d.default_camera_id || null;
    d.camera_cuts = d.camera_cuts || [];
    d.camera_cuts.push({ id: crypto.randomUUID(), frame: currentFrame,
      end_frame: Math.min(currentFrame + 24, d.duration_frames), camera_id: camId });
    d.camera_cuts.sort((a, b) => a.frame - b.frame);
    markDirty();
    syncFrame(currentFrame);
  }
  function updateCut(id, patch) {
    pushUndo();
    const d = docRef.current;
    const c = (d?.camera_cuts || []).find(x => x.id === id);
    if (!c) return;
    const segs = cutSegments(d);
    const idx = segs.findIndex(x => x.id === id);
    const low = idx > 0 ? segs[idx - 1].end_frame : 1;
    const high = idx < segs.length - 1 ? segs[idx + 1].frame : d.duration_frames;
    const next = { ...c, ...patch };
    const frame = Math.max(low, Math.min(Math.round(Number(next.frame) || c.frame), high - 1));
    const end = Math.max(frame + 1, Math.min(Math.round(Number(next.end_frame) || c.end_frame || frame + 24), high));
    c.frame = frame; c.end_frame = end;
    if (patch.camera_id) c.camera_id = patch.camera_id;
    setDoc({ ...d });
    markDirty();
    syncFrame(currentFrame);
  }
  function removeCut(id) {
    pushUndo();
    const d = docRef.current;
    if (!d) return;
    d.camera_cuts = (d.camera_cuts || []).filter(c => c.id !== id);
    markDirty();
    syncFrame(currentFrame);
  }

  // 时间轴上拖动镜头段：拖条身平移、拖两端改时长；一次拖动只记一次撤销
  const cutDragRef = useRef(null);
  function beginCutDrag(e, cut, mode) {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const d = docRef.current;
    const segs = cutSegments(d);
    const idx = segs.findIndex(c => c.id === cut.id);
    const low = idx > 0 ? segs[idx - 1].end_frame : 1;
    const high = idx < segs.length - 1 ? segs[idx + 1].frame : d.duration_frames;
    cutDragRef.current = { id: cut.id, mode, x: e.clientX, captureEl: e.currentTarget,
      start: cut.frame, end: cut.end_frame ?? segs[idx]?.end_frame ?? cut.frame + 24,
      low, high, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function applyCutDrag(e) {
    const drag = cutDragRef.current;
    if (!drag) return;
    const delta = Math.round((e.clientX - drag.x) / FRAME_PX);
    if (!delta && !drag.moved) return;
    if (!drag.moved) { pushUndo(); drag.moved = true; }
    const len = drag.end - drag.start;
    let s = drag.start, en = drag.end;
    if (drag.mode === 'move') {
      s = Math.max(drag.low, Math.min(drag.high - len, drag.start + delta));
      en = s + len;
    } else if (drag.mode === 'start') {
      s = Math.max(drag.low, Math.min(drag.end - 1, drag.start + delta));
    } else {
      en = Math.max(drag.start + 1, Math.min(drag.high, drag.end + delta));
    }
    const d = docRef.current;
    const c = (d.camera_cuts || []).find(x => x.id === drag.id);
    if (!c || (c.frame === s && c.end_frame === en)) return;
    c.frame = s; c.end_frame = en;
    setDoc({ ...d });
    markDirty();
    syncFrame(currentFrame);
  }
  function endCutDrag(e) {
    const drag = cutDragRef.current;
    if (!drag) return;
    cutDragRef.current = null;
    try {
      if (drag.captureEl?.hasPointerCapture?.(e.pointerId)) drag.captureEl.releasePointerCapture(e.pointerId);
    } catch { /* 已释放 */ }
    if (!drag.moved) syncFrame(drag.start); // 单纯点击：跳到段起点
  }

  // 恢复布景历史快照
  function restoreHistory(entry) {
    pushUndo();
    applyDocument(entry.document).then(() => {
      markDirty();
    });
  }

  // 左栏搜索过滤（角色 / 相机）
  const q = search.trim().toLowerCase();
  const visibleActors = q
    ? (doc?.objects || []).filter(o => o.kind === 'actor' && (o.name || o.id).toLowerCase().includes(q))
    : (doc?.objects || []).filter(o => o.kind === 'actor');
  const visibleProps = q
    ? (doc?.objects || []).filter(o => o.kind === 'prop' && (o.name || o.id).toLowerCase().includes(q))
    : (doc?.objects || []).filter(o => o.kind === 'prop');
  const visibleCameras = q
    ? (camMgrRef.current?.all() || []).filter(c => (c.name || c.id).toLowerCase().includes(q))
    : (camMgrRef.current?.all() || []);

  const loadingOverlay = loading
    ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg)] text-[var(--fg-4)]">加载导演台...</div>
    : null;
  const panoBusyOverlay = panoBusy
    ? <div className="fixed top-14 left-1/2 -translate-x-1/2 z-50 rounded-full border border-[var(--line)] bg-[var(--panel-2)] px-4 py-1.5 text-xs text-[var(--fg)] shadow-lg pointer-events-none">正在生成场景 360° 全景图…</div>
    : null;

  const selectedActor = selectedType === 'actor' ? actorMgrRef.current?.get(selectedId) : null;
  const selectedProp = selectedType === 'prop' ? propMgrRef.current?.get(selectedId) : null;
  const selectedCam = selectedType === 'camera' ? camMgrRef.current?.get(selectedId) : null;
  const selectedMove = selectedType === 'move' ? (doc?.camera_moves || []).find(m => m.id === selectedMoveId) : null;
  // 左侧「运镜」tab 的当前机位：选中机位或选中某条运镜（selectedId 仍指向所属机位）时都展示「已添加运镜」列表，便于添加后直接删除
  const moveListCamId = (selectedType === 'camera' || selectedType === 'move')
    && (doc?.cameras || []).some(c => c.id === selectedId) ? selectedId : null;
  // 当前帧生效的镜头段机位（无段覆盖即主镜头）：非当前镜头的运镜条淡化，避免视觉混乱
  const activeShotCamId = doc
    ? (cutSegments(doc).find(c => currentFrame >= c.frame && currentFrame < c.end_frame)?.camera_id || doc.default_camera_id)
    : null;

  return (
    <div className="relative flex flex-col h-screen bg-[var(--bg)] text-[var(--fg)]">
      {/* 顶栏 */}
      <div className="flex items-center gap-3 px-4 py-2 bg-[var(--panel-2)] border-b border-[var(--line)] shrink-0">
        <Button size="sm" variant="flat" onClick={() => { window.location.href = '/?mode=projects'; }}>← 返回</Button>
        <span className="text-base font-semibold whitespace-nowrap shrink-0">3D 导演台</span>
        {doc?.panorama?.panorama && <span className="text-xs px-2 py-0.5 rounded-full bg-[#22D3EE]/15 text-[#0891B2] whitespace-nowrap" title="当前工程使用 360° 全景图作为场景背景（场景图全景模式）">场景全景</span>}
        {dirty && <span className="shrink-0 whitespace-nowrap text-xs px-2 py-0.5 rounded-full bg-[#F59E0B]/20 text-[#F59E0B]">未保存修改</span>}
        <Button size="sm" variant="flat" isDisabled={undoStackRef.current.length === 0} onClick={undo} title="撤销 (Ctrl+Z)">↶ 上一步</Button>
        <Button size="sm" variant="flat" isDisabled={redoStackRef.current.length === 0} onClick={redo} title="重做 (Ctrl+Shift+Z)">↷ 下一步</Button>
        <Input value={doc?.title ?? ''} onChange={e => { if (docRef.current) { docRef.current.title = e.target.value; markDirty(); setDoc({ ...docRef.current }); } }}
          placeholder="未命名工程" className="h-8 w-48 bg-white/[0.035] border-[var(--line)] text-sm" />
        <Button size="sm" variant="flat" onClick={newProject}>新建</Button>
        <Button size="sm" variant="flat" onClick={saveProject}>保存</Button>
        {cameraPreview ? (
          <>
            <Select size="sm" className="w-32 bg-white/[0.035] border-[var(--line)]"
              selectedKey={previewCamId || camMgrRef.current?.activeCamera?.id || ''}
              onSelectionChange={k => switchPreviewCam(selKey(k))} title="切换预览的相机">
              {(doc?.cameras || []).map(c => (
                <SelectItem key={c.id} id={c.id}>{c.name || c.id.slice(0, 8)}</SelectItem>
              ))}
            </Select>
            <Button size="sm" variant="flat" color="default"
              onClick={toggleCameraPreview}>退出预览</Button>
          </>
        ) : (
          <Button size="sm" variant="flat" color="default"
            onClick={toggleCameraPreview}>机位预览</Button>
        )}
        <div className="flex-1" />
        <Button size="sm" variant="flat" className="bg-[#34D399]/20 text-[#34D399]" isLoading={importing}
          onClick={() => (shotPicker ? setShotPicker(null) : openShotPicker())}
          title="读取分镜审查数据，勾选分镜后用内置角色/道具/机位/运镜自动搭建场景">从分镜生成</Button>
        <Button size="sm" variant="flat" className="bg-[#A78BFA]/20 text-[#A78BFA]"
          onClick={() => setAiChatOpen(!aiChatOpen)}>AI 助手</Button>
        <div className="relative demo-dropdown">
          <Button size="sm" variant="flat" className="bg-[#22D3EE]/20 text-[#22D3EE]"
            onClick={() => setDemoOpen(!demoOpen)}>工程demo</Button>
          {demoOpen && (
            <div className="absolute right-0 top-full mt-1 z-50 min-w-[140px] rounded-lg border border-[var(--line)] bg-white/[0.035] shadow-lg py-1">
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => loadDemo('two')}>双人互动</button>
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => loadDemo('meeting')}>多人开会</button>
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => loadDemo('yoga')}>两人瑜伽</button>
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => loadDemo('waypoints')}>寻路 Demo</button>
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => loadDemo('camerapath')} title="环绕主镜头 → 近景特写（推/升/跟）">镜头寻路 Demo</button>
            </div>
          )}
        </div>
        <div className="relative demo-dropdown">
          <Button size="sm" variant="flat" onClick={() => setExportOpen(!exportOpen)}>导出 / 历史 ▾</Button>
          {exportOpen && (
            <div className="absolute right-0 top-full mt-1 z-50 min-w-[140px] rounded-lg border border-[var(--line)] bg-[var(--panel-2)] shadow-lg py-1">
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => { setExportOpen(false); exportProject(); }}>导出工程</button>
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => { setExportOpen(false); setExportPreviewOpen(true); }}>导出预演</button>
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => { setExportOpen(false); exportFrame(); }}>导出静帧</button>
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => { setExportOpen(false); openShotRefs(); }}>导出分镜帧</button>
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => { setExportOpen(false); setHistoryOpen(true); }}>布景历史</button>
              <button className="w-full px-3 py-1.5 text-left text-sm hover:bg-white/[0.06]"
                onClick={() => { setExportOpen(false); setExportsOpen(true); }}>导出版本</button>
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* 左侧资产栏 */}
        <div className="w-56 bg-[var(--panel-2)] border-r border-[var(--line)] flex flex-col shrink-0">
          <Tabs selectedKey={leftTab} onSelectionChange={(k) => setLeftTab(String(k))} size="sm" className="px-2 pt-2">
            <Tab key="actors" id="actors" title="角色" />
            <Tab key="props" id="props" title="道具" />
            <Tab key="cameras" id="cameras" title="机位" />
            <Tab key="moves" id="moves" title="运镜" />
            <Tab key="paths" id="paths" title="路径" />
            <Tab key="newpath" id="newpath" title="新建路径" />
          </Tabs>
          <div className="px-2 pb-2">
            <Input placeholder="搜索对象" size="sm" className="w-full bg-white/[0.035] border-[var(--line)]"
              value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div className="flex-1 overflow-y-auto p-2">
            {leftTab === 'actors' && (
              <div className="space-y-2">
                <Button size="sm" variant="flat" onClick={() => setAssetModal({ type: 'actor' })}>+ 添加角色</Button>
                {ACTOR_GEOMETRIES.map(g => (
                  <Chip key={g} variant="flat" size="sm" onClick={() => addActor(g)}>{g === 'actor.male.v1' ? '男角色' : '女角色'}</Chip>
                ))}
                <div className="pt-2 border-t border-[var(--line)]">
                  <div className="text-xs text-[var(--fg-3)] mb-1">已添加（{visibleActors.length}）</div>
                  {visibleActors.length === 0 && <div className="text-xs text-[var(--fg-3)]">没有匹配的对象</div>}
                  {visibleActors.map(o => (
                    <div key={o.id}
                      className={`flex items-center gap-1 rounded text-sm ${selectedType === 'actor' && selectedId === o.id ? 'bg-[#22D3EE]/20 text-[#22D3EE]' : 'text-[var(--fg)] hover:bg-white/[0.05]'}`}>
                      <label className="relative w-4 h-4 shrink-0 cursor-pointer" title="点击改角色颜色"
                        onClick={e => e.stopPropagation()}>
                        <input type="color" value={o.color || '#bdbdbd'}
                          onChange={e => changeActorColor(o.id, e.target.value)}
                          className="absolute inset-0 w-4 h-4 opacity-0 cursor-pointer" />
                        <span className="block w-4 h-4 rounded-full border border-white/30" style={{ background: o.color || '#bdbdbd' }} />
                      </label>
                      <button type="button" className="flex-1 text-left py-1.5 truncate"
                        onClick={() => selectObject(o.id, 'actor')}>{o.name}</button>
                      <button type="button" className="text-[#EF4444] hover:text-[#FF6B6B] px-1 text-xs" title={'删除 ' + o.name}
                        onClick={() => deleteActor(o.id)}>✕</button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {leftTab === 'props' && (
              <div className="space-y-2">
                <Button size="sm" variant="flat" onClick={() => setAssetModal({ type: 'prop' })}>+ 添加道具</Button>
                <div className="pt-2 border-t border-[var(--line)]">
                  <div className="text-xs text-[var(--fg-3)] mb-1">已添加（{visibleProps.length}）</div>
                  {visibleProps.length === 0 && <div className="text-xs text-[var(--fg-4)]">还没有道具，点上面预设添加</div>}
                  {visibleProps.map(o => (
                    <div key={o.id} className={`flex items-center gap-1 rounded text-sm ${selectedType === 'prop' && selectedId === o.id ? 'bg-[#22D3EE]/20 text-[#22D3EE]' : 'text-[var(--fg)] hover:bg-white/[0.05]'}`}>
                      <span className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: o.color || '#bdbdbd' }} />
                      <button type="button" className="flex-1 text-left py-1.5 truncate"
                        onClick={() => selectObject(o.id, 'prop')}>{o.name}</button>
                      <button type="button" className="text-[#EF4444] hover:text-[#FF6B6B] px-1 text-xs" title={'删除 ' + o.name}
                        onClick={() => deleteProp(o.id)}>✕</button>
                    </div>
                  ))}
                </div>
                {PROP_GROUPS.map(group => (
                  <div key={group}>
                    <div className="text-xs text-[var(--fg-3)] mt-2 mb-1">{PROP_GROUP_LABELS[group] || group}</div>
                    <div className="flex flex-wrap gap-1">
                      {PROP_PRESETS.filter(p => p.group === group).map(p => (
                        <Chip key={p.name} variant="flat" size="sm" onClick={() => addProp(`prop.${p.name}.v1`)}>{PROP_LABELS[p.name] || p.name}</Chip>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {leftTab === 'cameras' && (
              <div className="space-y-2">
                <Button size="sm" variant="flat" onClick={addCamera}>+ 添加相机</Button>
                {visibleCameras.length === 0 && <div className="text-xs text-[var(--fg-3)]">没有匹配的对象</div>}
                {visibleCameras.map(cam => (
                  <div key={cam.id} className={`flex items-center gap-1 rounded-lg text-sm ${selectedId === cam.id && selectedType === 'camera' ? 'bg-[#22D3EE]/20' : 'hover:bg-white/[0.05]'}`}>
                    <button type="button" className="flex-1 text-left p-2 truncate"
                      onClick={() => selectObject(cam.id, 'camera')}>{cam.name || cam.id.slice(0, 8)}</button>
                    <button type="button" className="text-[#EF4444] hover:text-[#FF6B6B] px-2 text-xs" title={'删除 ' + (cam.name || cam.id)}
                      onClick={() => deleteCamera(cam.id)}>✕</button>
                  </div>
                ))}
                <div className="pt-2 border-t border-[var(--line)] space-y-1">
                  <div className="text-xs text-[var(--fg-3)]">机位预设{selectedType === 'camera' ? '（应用到当前机位）' : '（先选中机位）'}</div>
                  <div className="flex flex-wrap gap-1">
                    {CAMERA_PRESETS.map(p => (
                      <Chip key={p} variant="flat" size="sm"
                        onClick={() => {
                          if (selectedType !== 'camera') return;
                          const subject = (doc?.objects || []).find(o => o.kind === 'actor');
                          if (!subject) return;
                          const cam = camMgrRef.current?.get(selectedId);
                          if (!cam) return;
                          pushUndo();
                          camMgrRef.current.applyPreset(cam, p, subject.id);
                          markDirty();
                          syncFrame(currentFrame);
                        }}>{CAMERA_PRESET_LABELS[p] || p}</Chip>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {leftTab === 'moves' && (
              <div className="space-y-2">
                {/* 镜头段（自动切镜）：段内只启用该机位，段外回主镜头 */}
                <div className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/5 p-2 space-y-1">
                  <div className="text-xs text-[#EF4444] font-medium">镜头段（自动切镜）</div>
                  <div className="text-[10px] text-[var(--fg-4)]">
                    段内只启用该机位，结束自动回主镜头：{(doc?.cameras || []).find(c => c.id === doc?.default_camera_id)?.name || '主镜头'}
                  </div>
                  <Button size="sm" variant="flat" className="w-full" onClick={addCut}>＋ 在第 {currentFrame} 帧新建镜头段</Button>
                  {cutSegments(doc).map(c => (
                    <div key={c.id} className="rounded border border-[var(--line)] bg-white/[0.035] p-1 space-y-1">
                      <div className="flex items-center gap-1 text-xs">
                        <span className="flex-1 truncate">第 {c.frame}–{c.end_frame} 帧</span>
                        <button type="button" className="text-[#EF4444] hover:underline" onClick={() => removeCut(c.id)}>删除</button>
                      </div>
                      <Select size="sm" className="w-full" selectedKey={c.camera_id || ''}
                        onSelectionChange={k => updateCut(c.id, { camera_id: selKey(k) })}>
                        {(doc?.cameras || []).map(cam => <SelectItem key={cam.id} id={cam.id}>{cam.name || cam.id.slice(0, 8)}</SelectItem>)}
                      </Select>
                      <div className="flex gap-1">
                        <NumberField className="flex-1" label="起帧" value={c.frame} onCommit={v => updateCut(c.id, { frame: v })} />
                        <NumberField className="flex-1" label="止帧" value={c.end_frame} onCommit={v => updateCut(c.id, { end_frame: v })} />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="text-xs text-[var(--fg-3)] pt-2 border-t border-[var(--line)]">选择相机后添加运镜</div>
                {visibleCameras.length === 0 && <div className="text-xs text-[var(--fg-3)]">没有匹配的对象</div>}
                {visibleCameras.map(cam => (
                  <div key={cam.id} onClick={() => selectObject(cam.id, 'camera')}
                    className={`text-sm p-2 rounded-lg cursor-pointer ${moveListCamId === cam.id ? 'bg-[#22D3EE]/20 text-[#22D3EE]' : 'bg-white/[0.035] hover:bg-white/[0.09]'}`}>
                    {cam.name || cam.id.slice(0, 8)}
                  </div>
                ))}
                {moveListCamId && (
                  <div className="space-y-1">
                    <div className="text-xs text-[var(--fg-3)] mt-2">添加运镜到当前相机（起点＝当前帧）</div>
                    {MOVE_GROUPS.map(group => (
                      <div key={group}>
                        <div className="text-xs text-[var(--fg-3)]">{MOVE_GROUP_LABELS[group] || group}</div>
                        <div className="flex flex-wrap gap-1">
                          {MOVE_PRESETS.filter(m => m.group === group).map(m => (
                            <Chip key={m.id} variant="flat" size="sm"
                              onClick={() => addMove(moveListCamId, m.id, m.subject ? (doc?.objects || []).find(o => o.kind === 'actor')?.id : undefined)}>
                              {MOVE_LABELS[m.id] || m.id}
                            </Chip>
                          ))}
                        </div>
                      </div>
                    ))}
                    <div className="pt-2 border-t border-[var(--line)]">
                      <div className="text-xs text-[var(--fg-3)] mb-1">已添加运镜</div>
                      {(doc?.camera_moves || []).filter(mv => mv.camera_id === moveListCamId).length === 0 && (
                        <div className="text-xs text-[var(--fg-4)]">暂无</div>
                      )}
                      {(doc?.camera_moves || []).filter(mv => mv.camera_id === moveListCamId).map(mv => (
                        <div key={mv.id} className="flex items-center gap-1 text-xs px-1 py-0.5">
                          <span className="flex-1 truncate">{MOVE_LABELS[mv.kind] || mv.kind} · {mv.start_frame}–{mv.end_frame} 帧</span>
                          <button type="button" className="text-[#EF4444] hover:underline" onClick={() => removeMove(mv.id)}>删除</button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {leftTab === 'paths' && (
              <div className="space-y-2">
                <div className="text-xs text-[var(--fg-3)]">路径管理已移至整页视图</div>
                <Button size="sm" variant="flat" color="primary" onClick={() => setLeftTab('newpath')}>＋ 新建行动路径</Button>
              </div>
            )}
          </div>
        </div>

        {/* 中央区域：canvas 常驻底层（scene 绑定该 canvas，tab 切换不卸载），tab 页浮于其上 */}
        <div className="flex-1 min-w-0 relative flex flex-col">
          <div className="absolute inset-0">
            <canvas ref={canvasRef} className="w-full h-full block" />
          </div>
          {leftTab === 'newpath' ? (
          <NewPathTab doc={doc} objects={doc?.objects || []} duration={doc?.duration_frames || 96}
            pathPick={pathPick} onCancelPick={cancelPathPick} onFinishPick={finishPathPick}
            onPickStart={(cfg) => setPathPick({ targetId: cfg.targetId, motion: cfg.motion || 'linear', points: [],
              startFrame: cfg.startFrame, endFrame: cfg.endFrame, tempId: crypto.randomUUID() })}
            onCreated={(cfg) => { addPath(cfg); setLeftTab('paths'); }}
            onBack={() => setLeftTab('actors')} />
          ) : leftTab === 'paths' ? (
          <PathPage
            doc={doc}
            objects={(doc?.objects || [])}
            paths={doc?.motion_paths || []}
            selectedId={selectedPathId}
            onSelect={setSelectedPathId}
            showPaths={showPaths}
            onToggleShow={togglePaths}
            onCreate={() => setLeftTab('newpath')}
            onDelete={removePath}
            onUpdate={updatePath}
            onPickWaypoints={(p) => { setLeftTab('newpath'); setPathPick({ ...p, tempId: crypto.randomUUID() }); }}
            onBack={() => setLeftTab('actors')}
          />
          ) : (
          <div className="absolute inset-0 flex flex-col pointer-events-none">
            {/* 视口浮层：按钮/面板自带 pointer-events-auto，其余区域点击穿透到 canvas */}
            <div className="flex-1 relative min-w-0 min-h-0">
            <div className="absolute top-2 left-2 flex gap-2 pointer-events-auto">
              <Button size="sm" variant="flat" color={showPaths ? 'primary' : 'default'} onClick={togglePaths}>行动路径</Button>
              <Button size="sm" variant="flat" onClick={() => setLeftTab('newpath')}>+ 新建行动路径</Button>
            </div>
            {pathPick && (
              <div className="absolute top-12 left-2 rounded-lg bg-[var(--panel-2)] border border-[var(--line)] p-2 space-y-1 max-w-56 pointer-events-auto">
                <div className="text-[11px]">寻路点选：已点 {pathPick.points.length} 个（≥2 可完成）<br /><span className="text-[var(--fg-4)]">点击地面依次添加路径点，拖拽可转视角</span></div>
                <div className="flex gap-1">
                  <Button size="sm" variant="flat" color="primary" isDisabled={pathPick.points.length < 2} onClick={finishPathPick}>完成</Button>
                  <Button size="sm" variant="flat" onClick={cancelPathPick}>取消</Button>
                </div>
              </div>
            )}
            {curvePick && (
              <div className="absolute top-12 left-2 rounded-lg bg-[var(--panel-2)] border border-[var(--line)] p-2 space-y-1 max-w-56 pointer-events-auto">
                <div className="text-[11px]">运镜曲线点选：已点 {curvePick.points.length} 个（≥2 可完成）<br /><span className="text-[var(--fg-4)]">点击地面依次添加航点，拖拽可转视角</span></div>
                <div className="flex gap-1">
                  <Button size="sm" variant="flat" color="primary" isDisabled={curvePick.points.length < 2} onClick={finishCurvePick}>完成</Button>
                  <Button size="sm" variant="flat" onClick={cancelCurvePick}>取消</Button>
                </div>
              </div>
            )}
            {showPaths && !pathPick && (doc?.motion_paths || []).length > 0 && (
              <div className="absolute top-12 left-2 rounded-lg bg-[var(--panel-2)] border border-[var(--line)] p-2 space-y-1 max-w-56 pointer-events-auto">
                <div className="text-[10px] text-[var(--fg-3)]">行动路径（{doc.motion_paths.length}）</div>
                {doc.motion_paths.map(p => (
                  <div key={p.id} className="flex items-center gap-1 text-[11px]">
                    <span className="flex-1 truncate">{p.kind === 'waypoints' ? `寻路×${(p.points || []).length}` : p.kind} · {MOTION_LABEL[p.motion] || '匀速'} · {(doc.objects || []).find(o => o.id === p.target_id)?.name || (doc.cameras || []).find(c => c.id === p.target_id)?.name || '对象'} · {p.start_frame}-{p.end_frame}帧</span>
                    <button type="button" className="text-[#EF4444] hover:underline" onClick={() => removePath(p.id)}>删</button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 底部时间轴：切镜轨 + 每个机位一行运镜轨（对齐 reveric 标杆） */}
          <div className="h-40 bg-[var(--panel-2)] border-t border-[var(--line)] p-2 shrink-0 overflow-auto pointer-events-auto">
            {(doc?.tracks || []).length === 0 && (doc?.camera_moves || []).length === 0 && (
              <div className="text-[11px] text-[var(--fg-4)] mb-1">播放按关键帧轨道插值出动画；先在左侧选中对象、跳帧后「＋ 记录关键帧」，播放才有效果</div>
            )}
            <div className="flex items-center gap-2 mb-2">
              <Button size="sm" variant="flat" onClick={togglePlay}>{playing ? '暂停' : '播放'}</Button>
              <Button size="sm" variant="flat" color="primary" onClick={recordCurrentKeyframe} title="记录选中对象在当前帧的值（角色=姿态/道具=位置/相机=焦距）">记录关键帧</Button>
              <span className="text-sm text-[var(--fg-3)]">帧 {currentFrame} / {doc?.duration_frames || 96}</span>
              <NumberField className="w-24 shrink-0" label="总帧数" value={doc?.duration_frames || 96} onCommit={v => updateDuration(v)} />
              <span className="text-[10px] text-[var(--fg-4)] whitespace-nowrap">运镜条：拖中间移动 · 拖两端改时长</span>
              <input type="range" min={0} max={doc?.duration_frames || 96} value={currentFrame}
                onChange={e => onFrameChange(parseInt(e.target.value))}
                className="flex-1 accent-[#22D3EE]" />
            </div>
            <div className="relative bg-[var(--bg)] rounded-lg overflow-hidden" style={{ minHeight: 96, minWidth: `${(doc?.duration_frames || 96) * 8}px` }}>
              {/* 帧刻度（背景）：每帧 8px，帧数多时横向滚动，刻度不重叠 */}
              {Array.from({ length: (doc?.duration_frames || 96) + 1 }, (_, i) => i % 12 === 0 ? (
                <div key={i} className="absolute top-0 bottom-0 border-l border-[var(--line)] text-[10px] text-[var(--fg-3)] pl-1 z-0" style={{ left: `${i * 8}px` }}>{i}</div>
              ) : null)}
              {/* 镜头段轨：色块=段（拖中间移动，拖两端改时长）；空白处=主镜头段 */}
              <div className="relative h-5 border-b border-[var(--line)] z-10">
                <span className="absolute left-1 top-0 text-[10px] text-[var(--fg-4)] z-20 pointer-events-none">主镜头</span>
                {cutSegments(doc).map(cut => {
                  const camName = (doc?.cameras || []).find(c => c.id === cut.camera_id)?.name || '机位';
                  return (
                    <div key={cut.id}
                      title={`第 ${cut.frame}–${cut.end_frame} 帧 → ${camName}\n拖条身移动，拖两端调整时长；段外自动回主镜头`}
                      onPointerDown={e => beginCutDrag(e, cut, 'move')}
                      onPointerMove={applyCutDrag}
                      onPointerUp={endCutDrag}
                      onPointerCancel={endCutDrag}
                      className="absolute top-0.5 bottom-0.5 rounded text-[10px] flex items-center select-none touch-none bg-[#EF4444]/40 text-[#EF4444] border border-[#EF4444]/60 z-10"
                      style={{ left: `${cut.frame * FRAME_PX}px`, width: `${Math.max(16, (cut.end_frame - cut.frame) * FRAME_PX)}px` }}>
                      <span className="absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize bg-[#EF4444]/70 rounded-l"
                        title="拖动调整起点" onPointerDown={e => beginCutDrag(e, cut, 'start')} />
                      <span className="flex-1 truncate px-2 pointer-events-none">{camName}</span>
                      <span className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize bg-[#EF4444]/70 rounded-r"
                        title="拖动调整终点" onPointerDown={e => beginCutDrag(e, cut, 'end')} />
                    </div>
                  );
                })}
              </div>
              {/* 运镜轨：每个机位一行 */}
              {(doc?.cameras || []).map(cam => (
                <div key={cam.id} className="relative h-5 border-b border-[var(--line)] z-10">
                  <span className="absolute left-1 top-0 text-[10px] text-[var(--fg-3)] z-20">{cam.name || cam.id.slice(0, 6)}</span>
                  {(doc?.camera_moves || []).filter(mv => mv.camera_id === cam.id).map(mv => (
                    <div key={mv.id}
                      title={`${MOVE_LABELS[mv.kind] || mv.kind} · ${mv.start_frame}-${mv.end_frame} 帧\n拖条身移动区间，拖左右两端调整时长`}
                      onPointerDown={e => beginMoveDrag(e, mv, 'move')}
                      onPointerMove={applyMoveDrag}
                      onPointerUp={endMoveDrag}
                      onPointerCancel={endMoveDrag}
                      className={'absolute top-0.5 bottom-0.5 rounded text-[10px] flex items-center select-none touch-none ' +
                        (selectedMoveId === mv.id ? 'bg-[#22D3EE] text-[var(--bg)]' : 'bg-[#22D3EE]/40 text-[#22D3EE] hover:bg-[#22D3EE]/60') +
                        (activeShotCamId && mv.camera_id !== activeShotCamId ? ' opacity-25 ' : '')}
                      style={{ left: `${mv.start_frame * FRAME_PX}px`,
                        width: `${Math.max(14, (mv.end_frame - mv.start_frame) * FRAME_PX)}px` }}>
                      <span className="absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize bg-[#22D3EE]/70 rounded-l"
                        title="拖动调整起点"
                        onPointerDown={e => beginMoveDrag(e, mv, 'start')} />
                      <span className="flex-1 truncate px-2 pointer-events-none">{MOVE_LABELS[mv.kind] || mv.kind}</span>
                      <span className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize bg-[#22D3EE]/70 rounded-r"
                        title="拖动调整终点"
                        onPointerDown={e => beginMoveDrag(e, mv, 'end')} />
                    </div>
                  ))}
                </div>
              ))}
              {/* 当前帧指示器（贯穿所有轨道） */}
              <div className="absolute top-0 bottom-0 w-0.5 bg-[#F59E0B] z-30 pointer-events-none"
                style={{ left: `${currentFrame * 8}px` }} />
            </div>
          </div>
        </div>
        )}
        </div>

        {/* 右侧属性面板 */}
        <div className="w-64 bg-[var(--panel-2)] border-l border-[var(--line)] p-3 overflow-y-auto shrink-0">
          {selectedType === 'actor' && selectedActor && (
            <>
              <ActorPanel actor={selectedActor} onChange={(prop, val) => {
                // 先写回 doc 并触发重渲染：否则受控滑块/输入框的 value 不更新，拖动即弹回（控件看起来失灵）
                const obj = (docRef.current?.objects || []).find(o => o.id === selectedId);
                let camDelta = null;
                if (obj) {
                  if (prop === 'position') {
                    const prev = Array.isArray(obj.position) ? obj.position : [0, 0, 0];
                    camDelta = [val[0] - (prev[0] || 0), val[1] - (prev[1] || 0), val[2] - (prev[2] || 0)];
                    obj.position = val;
                  }
                  if (prop === 'rotation') obj.rotation = val;
                  if (prop === 'scale') obj.scale = val;
                  if (prop === 'color') obj.color = val;
                  if (prop === 'visible') obj.visible = val;
                  if (prop === 'pose') obj.pose = val;
                  setDoc({ ...docRef.current });
                }
                if (prop === 'position') {
                  actorMgrRef.current.setPosition(selectedId, val);
                  syncCamsWithObject(selectedId, camDelta);
                }
                if (prop === 'rotation') actorMgrRef.current.setRotation(selectedId, val);
                if (prop === 'scale') actorMgrRef.current.setScale(selectedId, val);
                if (prop === 'color') actorMgrRef.current.setColor(selectedId, val);
                if (prop === 'visible') actorMgrRef.current.setVisible(selectedId, val);
                if (prop === 'pose') actorMgrRef.current.applyPose(selectedId, val);
                markDirty();
                sceneRef.current?.render();
              }} onBeforeChange={pushUndo} onDelete={() => { deleteActor(selectedId); markDirty(); }} onDuplicate={() => duplicateActor(selectedId)} />
              <KeyframeSection targetId={selectedId} doc={doc} currentFrame={currentFrame} recordProperty="pose" recordLabel="姿态"
                onRecord={() => recordKey(selectedId, 'pose', { ...selectedActor.def.pose })}
                onJump={f => syncFrame(f)} onRemoveTrack={removeTrack} onRemoveKey={removeKey} onSetEasing={setTrackEasing} />
            </>
          )}
          {selectedType === 'prop' && selectedProp && (
            <>
              <PropPanel prop={selectedProp} actors={(doc?.objects || []).filter(o => o.kind === 'actor')} onChange={(field, val) => {
                if (field === 'mount') {
                  // 挂载变更：写回 manager 的 def（同步读 def.mount）
                  const p = propMgrRef.current?.props.get(selectedId);
                  if (val) p.def.mount = { actor_id: val.actor_id, socket: val.socket };
                  else if (p) delete p.def.mount;
                  const obj = (docRef.current?.objects || []).find(o => o.id === selectedId);
                  if (obj) { if (val) obj.mount = { actor_id: val.actor_id, socket: val.socket }; else delete obj.mount; }
                  markDirty();
                  mountSync.syncAll(actorMgrRef.current, propMgrRef.current);
                  sceneRef.current?.render();
                  return;
                }
                // 与 ActorPanel 一致：先写回 doc 并刷新 React，受控滑块/输入框才不会拖动即弹回
                const obj = (docRef.current?.objects || []).find(o => o.id === selectedId);
                let camDelta = null;
                if (obj && field !== 'mount') {
                  if (field === 'position') {
                    const prev = Array.isArray(obj.position) ? obj.position : [0, 0, 0];
                    camDelta = [val[0] - (prev[0] || 0), val[1] - (prev[1] || 0), val[2] - (prev[2] || 0)];
                    obj.position = val;
                  }
                  if (field === 'rotation') obj.rotation = val;
                  if (field === 'scale') obj.scale = val;
                  if (field === 'color') obj.color = val;
                  if (field === 'visible') obj.visible = val;
                  setDoc({ ...docRef.current });
                }
                if (field === 'position') {
                  propMgrRef.current.setPosition(selectedId, val);
                  syncCamsWithObject(selectedId, camDelta);
                }
                if (field === 'rotation') propMgrRef.current.setRotation(selectedId, val);
                if (field === 'scale') propMgrRef.current.setScale(selectedId, val);
                if (field === 'color') propMgrRef.current.setColor(selectedId, val);
                if (field === 'visible') propMgrRef.current.setVisible(selectedId, val);
                markDirty();
                sceneRef.current?.render();
              }} onDelete={() => deleteProp(selectedId)} />
              <KeyframeSection targetId={selectedId} doc={doc} currentFrame={currentFrame} recordProperty="position" recordLabel="位置"
                onRecord={() => { const p = selectedProp.model.position; recordKey(selectedId, 'position', [p.x, p.y, p.z]); }}
                onJump={f => syncFrame(f)} onRemoveTrack={removeTrack} onRemoveKey={removeKey} onSetEasing={setTrackEasing} />
            </>
          )}
          {selectedType === 'camera' && selectedCam && (
            <>
              <CameraPanel camera={selectedCam} objects={doc?.objects || []} currentFrame={currentFrame} onChange={(prop, val) => {
                if (val !== undefined) selectedCam[prop] = val;
                setDoc({ ...docRef.current });
                camMgrRef.current._apply(selectedCam, currentFrame);
                markDirty();
                sceneRef.current?.render();
              }} onTargetChange={(patch) => {
                const nt = { ...(selectedCam.camera_target || { mode: 'point', point: [0, 1, 0] }), ...patch };
                // 切到对象/骨骼模式且未指定目标时，默认选第一个角色，避免空目标警告
                if ((patch.mode === 'object' || patch.mode === 'bone') && !nt.target_id) {
                  const first = (doc?.objects || []).find(o => o.kind === 'actor') || (doc?.objects || [])[0];
                  if (first) nt.target_id = first.id;
                }
                selectedCam.camera_target = nt;
                camMgrRef.current._apply(selectedCam, currentFrame);
                markDirty();
                sceneRef.current?.render();
              }} onPreset={(presetId) => {
                const subject = (doc?.objects || []).find(o => o.kind === 'actor');
                if (!subject) return;
                pushUndo();
                camMgrRef.current.applyPreset(selectedCam, presetId, subject.id);
                markDirty();
                syncFrame(currentFrame);
              }} onCaptureCurrent={() => {
                // 取当前编辑视角：把 OrbitControls 相机位姿写回机位定义（自由视角模式）
                const cam3 = sceneRef.current?.camera;
                if (!cam3) return;
                pushUndo();
                selectedCam.position = [cam3.position.x, cam3.position.y, cam3.position.z];
                selectedCam.rotation = [cam3.quaternion.x, cam3.quaternion.y, cam3.quaternion.z, cam3.quaternion.w];
                selectedCam.orientation_mode = 'free';
                setDoc({ ...docRef.current });
                camMgrRef.current._apply(selectedCam, currentFrame);
                markDirty();
                sceneRef.current?.render();
              }} onAimActor={() => {
                // 对准角色：保持当前视线方向与到主体的距离，把机位重新摆到角色正对位置（look_at + object）
                const actors = (doc?.objects || []).filter(o => o.kind === 'actor');
                if (!actors.length) { toast.error('场景里还没有角色，无法对准'); return; }
                const three = selectedCam._three;
                const basePos = selectedCam.position || [3, 2, 5];
                const p = three?.position || { x: basePos[0], y: basePos[1], z: basePos[2] };
                // 优先当前注视的角色；目标不是角色时取离机位最近的演员
                let actor = actors.find(a => a.id === selectedCam.camera_target?.target_id);
                if (!actor) {
                  let bestD = Infinity;
                  for (const a of actors) {
                    const ap = a.position || [0, 0, 0];
                    const d = Math.hypot((ap[0] || 0) - p.x, (ap[1] || 0) + AIM_TARGET_HEIGHT - p.y, (ap[2] || 0) - p.z);
                    if (d < bestD) { bestD = d; actor = a; }
                  }
                }
                if (!actor) return;
                const ap = actor.position || [0, 0, 0];
                pushUndo();
                const forward = cameraForward(selectedCam);
                const distance = Math.hypot((ap[0] || 0) - p.x, (ap[1] || 0) + AIM_TARGET_HEIGHT - p.y, (ap[2] || 0) - p.z);
                reaimCameraAtActor(selectedCam, actor, { forward, distance });
                camMgrRef.current._apply(selectedCam, currentFrame);
                setDoc({ ...docRef.current });
                markDirty();
                sceneRef.current?.render();
              }} />
              <KeyframeSection targetId={selectedId} doc={doc} currentFrame={currentFrame} recordProperty="focal_length_mm" recordLabel="焦距"
                onRecord={() => recordKey(selectedId, 'focal_length_mm', selectedCam.focal_length_mm || 50)}
                onJump={f => syncFrame(f)} onRemoveTrack={removeTrack} onRemoveKey={removeKey} onSetEasing={setTrackEasing} />
            </>
          )}
          {selectedType === 'move' && selectedMove && (
            <MovePanel
              move={selectedMove}
              camera={(doc?.cameras || []).find(c => c.id === selectedMove.camera_id)}
              objects={doc?.objects || []}
              duration={doc?.duration_frames || 96}
              onChange={(patch) => updateMove(selectedMove.id, patch)}
              onDelete={() => removeMove(selectedMove.id)}
              onEditCurve={(moveId) => beginCurvePick(moveId)}
            />
          )}
          {!selectedId && doc && (
            <ScenePanel doc={doc} onLighting={updateLighting} onAspect={setAspect} onSwapOrientation={swapOrientation} />
          )}
        </div>
      </div>

      {/* 布景历史 Modal */}
      <Modal isOpen={historyOpen} onClose={() => setHistoryOpen(false)}>
        <ModalContent>
          <ModalHeader>布景历史</ModalHeader>
          <ModalBody>
            {(doc?.history || []).length === 0 ? (
              <div className="text-sm text-[var(--fg-3)]">保存后会在这里记一版</div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {[...(doc?.history || [])].reverse().map(h => (
                  <div key={h.revision} className="flex items-center gap-2 rounded-lg bg-white/[0.035] p-2">
                    <span className="text-sm flex-1">第 {h.revision} 版 · {new Date(h.savedAt).toLocaleString('zh-CN')}</span>
                    <Button size="sm" variant="flat" onClick={() => { restoreHistory(h); setHistoryOpen(false); }}>恢复</Button>
                  </div>
                ))}
              </div>
            )}
          </ModalBody>
          <ModalFooter><Button variant="flat" onClick={() => setHistoryOpen(false)}>关闭</Button></ModalFooter>
        </ModalContent>
      </Modal>

      {/* 导出版本 Modal */}
      <Modal isOpen={exportsOpen} onClose={() => setExportsOpen(false)}>
        <ModalContent>
          <ModalHeader>导出版本</ModalHeader>
          <ModalBody>
            {(doc?.exports || []).length === 0 ? (
              <div className="text-sm text-[var(--fg-3)]">{'导出预演或分镜帧后会按 v{n} 编号记录在这里'}</div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {(doc?.exports || []).slice().reverse().map((e, i) => (
                  <div key={i} className="flex items-center gap-2 rounded-lg bg-white/[0.035] p-2">
                    <span className="text-sm flex-1">{e.name}{e.kind === 'still' ? `（第 ${e.frame} 帧）` : ''}</span>
                    <span className="text-xs text-[var(--fg-3)]">{new Date(e.savedAt).toLocaleString('zh-CN')}</span>
                  </div>
                ))}
              </div>
            )}
          </ModalBody>
          <ModalFooter><Button variant="flat" onClick={() => setExportsOpen(false)}>关闭</Button></ModalFooter>
        </ModalContent>
      </Modal>

      {/* 导出预演设置弹框：画幅 / 分辨率 / 帧数 / 模式 */}
      <Modal isOpen={exportPreviewOpen} onClose={() => setExportPreviewOpen(false)}>
        <ModalContent>
          <ModalHeader>导出预演</ModalHeader>
          <ModalBody>
            <div className="space-y-4">
              {/* 画幅 */}
              <div className="flex items-center justify-between">
                <span className="text-sm text-[var(--fg-2)]">画幅</span>
                <div className="flex gap-1">
                  {['16:9', '9:16'].map(r => (
                    <button key={r} size="sm" variant={exportRatio === r ? 'solid' : 'flat'}
                      className="px-3 text-xs"
                      onClick={() => setExportRatio(r)}>
                      {r === '16:9' ? '横屏 16:9' : '竖屏 9:16'}
                    </button>
                  ))}
                </div>
              </div>
              {/* 分辨率 */}
              <div className="flex items-center justify-between">
                <span className="text-sm text-[var(--fg-2)]">分辨率</span>
                <Select size="sm" className="w-24 bg-white/[0.035] border-[var(--line)]"
                  selectedKey={exportRes} onSelectionChange={k => setExportRes(selKey(k))}
                  title="导出分辨率（仅 360p / 480p）">
                  <SelectItem key="360p" id="360p">360p</SelectItem>
                  <SelectItem key="480p" id="480p">480p</SelectItem>
                </Select>
              </div>
              {/* 帧率 */}
              <div className="flex items-center justify-between">
                <span className="text-sm text-[var(--fg-2)]">帧率</span>
                <Select size="sm" className="w-28 bg-white/[0.035] border-[var(--line)]"
                  selectedKey={exportFps} onSelectionChange={k => setExportFps(selKey(k))}
                  title="导出视频帧率：场景 24fps，导出 6fps = 每 4 个场景帧取 1 帧，导出视频保持正常速度">
                  <SelectItem key="6" id="6">6 帧/秒</SelectItem>
                  <SelectItem key="12" id="12">12 帧/秒</SelectItem>
                  <SelectItem key="24" id="24">24 帧/秒</SelectItem>
                </Select>
              </div>
              {/* 模式 */}
              <div className="flex items-center justify-between">
                <span className="text-sm text-[var(--fg-2)]">模式</span>
                <Select size="sm" className="w-24 bg-white/[0.035] border-[var(--line)]"
                  selectedKey={exportMode} onSelectionChange={k => setExportMode(selKey(k))}
                  title="导出模式：常规颜色 / depth 深度灰度">
                  <SelectItem key="color" id="color">常规</SelectItem>
                  <SelectItem key="depth" id="depth">depth</SelectItem>
                </Select>
              </div>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="flat" onClick={() => setExportPreviewOpen(false)}>取消</Button>
            <Button variant="solid" isLoading={exportingVideo}
              onClick={() => { setExportPreviewOpen(false); exportPreviewVideo(Number(exportFps)); }}>
              {exportingVideo ? '导出 ' + exportProgress : '开始导出'}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* 资产选择弹窗 */}
      <Modal isOpen={!!assetModal} onClose={() => setAssetModal(null)}>
        <ModalContent>
          <ModalHeader>{assetModal?.type === 'actor' ? '选择角色' : '选择道具'}</ModalHeader>
          <ModalBody>
            {assetModal?.type === 'actor' ? (
              <div className="space-y-2">
                {ACTOR_GEOMETRIES.map(g => (
                  <Chip key={g} variant="flat" onClick={() => addActor(g)}>{g === 'actor.male.v1' ? '男角色' : '女角色'}</Chip>
                ))}
              </div>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {PROP_GROUPS.map(group => (
                  <div key={group}>
                    <div className="text-xs text-[var(--fg-3)] mb-1">{PROP_GROUP_LABELS[group] || group}</div>
                    <div className="flex flex-wrap gap-1">
                      {PROP_PRESETS.filter(p => p.group === group).map(p => (
                        <Chip key={p.name} variant="flat" onClick={() => addProp(`prop.${p.name}.v1`)}>{PROP_LABELS[p.name] || p.name}</Chip>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </ModalBody>
          <ModalFooter><Button variant="flat" onClick={() => setAssetModal(null)}>取消</Button></ModalFooter>
        </ModalContent>
      </Modal>

      {/* 从分镜生成：第 1 步选择分镜 → 第 2 步选择生成模式（场景图全景 / 模型道具） */}
      <Modal isOpen={!!shotPicker} onClose={() => { if (!importing) setShotPicker(null); }}>
        <ModalContent className="w-[min(92vw,34rem)] max-h-[82vh]">
          <ModalHeader className="flex items-center justify-between gap-2">
            <span>{shotPicker?.step === 'mode' ? '选择场景生成模式' : '从分镜生成场景'}</span>
            <span className="text-xs font-normal text-[var(--fg-3)]">
              {shotPicker?.step === 'mode' ? `已选 ${shotPicker?.selected?.size || 0} 个分镜` : '第 1 步 / 共 2 步'}
            </span>
          </ModalHeader>
          <ModalBody className="space-y-3">
            {shotPicker?.step === 'mode' ? (() => {
              const pickedShot = (shotPicker?.shots || []).find(s => shotPicker?.selected?.has(s.id));
              const clip = (t, n) => { const v = String(t || '').replace(/\s+/g, ' ').trim(); return v.length > n ? v.slice(0, n) + '…' : v; };
              const mode = shotPicker?.mode || 'model';
              const modes = [
                { key: 'model', title: '模型道具模式', badge: '默认', desc: '保留 sculta 场景建模：地板 + 1-2 面墙 + 极少数主体道具（已最简化、墙面与物件全部落地不漂浮），再放入白模人物。无需生图后端，导入更快。' },
                { key: 'panorama', title: '场景图全景模式', badge: '最贴合场景', desc: '根据分镜场景图，调用内置 Qwen-Image 2.1 全景 LoRA 生成 360° 全景图作为场景背景，再放入白模人物，画面最贴合分镜场景。需启动生图后端，约 1-2 分钟。' },
                { key: 'gaussian', title: '使用高斯场景', badge: '立体 3D', desc: '直接用分镜的场景参考图重建精简 3D 高斯背景并自动加载，不必先生成 360° 全景图；白模人物与立体场景同框，约 30 秒。' },
              ];
              return (
                <div className="space-y-3">
                  <div className="rounded-lg bg-white/[0.035] border border-[var(--line)] px-3 py-2 text-xs text-[var(--fg-2)]">
                    已选分镜：<span className="text-[var(--fg)] font-medium">#{pickedShot?.idx ?? '?'} {clip(pickedShot?.scene_name, 18) || '（未命名场景）'}</span>
                    <span className="text-[var(--fg-4)]"> · {clip([pickedShot?.camera, pickedShot?.visual].filter(Boolean).join(' / '), 42) || '—'}</span>
                  </div>
                  <div className="text-xs text-[var(--fg-3)]">请选择场景生成模式：</div>
                  {modes.map(m => {
                    const active = mode === m.key;
                    return (
                      <div key={m.key} role="button" tabIndex={0}
                        onClick={() => pickerSetMode(m.key)}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickerSetMode(m.key); } }}
                        className={`rounded-xl border-2 p-3 cursor-pointer transition-colors ${active ? 'border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_12%,transparent)]' : 'border-[var(--line)] hover:bg-white/[0.035]'}`}>
                        <div className="flex items-center gap-2">
                          <div className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 flex items-center justify-center ${active ? 'border-[var(--accent)]' : 'border-[var(--line-strong)]'}`}>
                            {active ? <div className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" /> : null}
                          </div>
                          <span className="text-sm font-semibold text-[var(--fg)]">{m.title}</span>
                          <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${m.key === 'panorama' ? 'bg-[#22D3EE]/15 text-[#0891B2]' : m.key === 'gaussian' ? 'bg-[#A78BFA]/20 text-[#7C3AED]' : 'bg-[var(--panel-3)]/60 text-[var(--fg-2)]'}`}>{m.badge}</span>
                        </div>
                        <div className="mt-1.5 pl-5 text-xs text-[var(--fg-3)] leading-relaxed">{m.desc}</div>
                      </div>
                    );
                  })}
                </div>
              );
            })() : (
            <>
            <div className="flex gap-2">
              <Select size="sm" className="flex-1 bg-white/[0.035] border-[var(--line)]"
                selectedKeys={selectKeys(shotPicker?.projectId)} placeholder="选择来源项目"
                onSelectionChange={k => loadPickerShots(pickKey(k))}>
                {(shotPicker?.projects || []).map(pj => <SelectItem key={pj.id} id={pj.id}>{pj.name || pj.id}</SelectItem>)}
              </Select>
              <Select size="sm" className="w-36 bg-white/[0.035] border-[var(--line)]"
                selectedKeys={selectKeys(shotPicker?.chapter)} placeholder="请选择章节"
                isDisabled={!shotPicker?.shots?.length}
                onSelectionChange={k => pickerSelectChapter(pickKey(k))}>
                {(shotPicker?.chapters || []).map(c => <SelectItem key={c.title} id={c.title}>{c.title}（{c.shotCount || 0}镜）</SelectItem>)}
                {shotPicker?.shots?.some(s => !s.chapter)
                  ? <SelectItem key="__none__" id="__none__">（未分章）</SelectItem> : null}
              </Select>
            </div>
            {!shotPicker?.projectId
              ? <div className="text-xs text-[var(--fg-3)] py-8 text-center">请先选择来源项目（infinite 分镜工程）</div>
              : shotPicker.loading
                ? <div className="text-xs text-[var(--fg-3)] py-8 text-center">正在读取分镜…</div>
                : !shotPicker.shots.length
                  ? <div className="text-xs text-[var(--fg-3)] py-8 text-center">该项目还没有分镜，请先到「分镜审查」生成分镜</div>
                  : !shotPicker.chapter
                    ? <div className="text-xs text-[var(--fg-3)] py-8 text-center">请先选择章节，再从该章节中选择一个分镜</div>
                    : (() => {
                        // 只展示所选章节的分镜，单选（一次只能选一个分镜）
                        const shots = shotPicker.chapter === '__none__'
                          ? shotPicker.shots.filter(s => !s.chapter)
                          : shotPicker.shots.filter(s => s.chapter === shotPicker.chapter);
                        const clip = (t, n) => { const v = String(t || '').replace(/\s+/g, ' ').trim(); return v.length > n ? v.slice(0, n) + '…' : v; };
                        return (
                          !shots.length
                            ? <div className="text-xs text-[var(--fg-3)] py-8 text-center">该章节下还没有分镜</div>
                            : (
                              <div className="max-h-[46vh] overflow-y-auto space-y-1.5 pr-1">
                                {shots.map(s => {
                                  const picked = shotPicker.selected.has(s.id);
                                  return (
                                    <div key={s.id} role="button" tabIndex={0}
                                      onClick={() => selectPickerShot(s.id)}
                                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') selectPickerShot(s.id); }}
                                      className={`flex items-start gap-2 rounded-lg border px-2 py-1.5 cursor-pointer transition-colors ${
                                        picked ? 'border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_12%,transparent)]' : 'border-[var(--line)] hover:bg-white/[0.05]'}`}>
                                      <div className={`mt-0.5 w-3.5 h-3.5 rounded-full border-2 shrink-0 flex items-center justify-center ${
                                        picked ? 'border-[var(--accent)]' : 'border-[var(--line-strong)]'}`}>
                                        {picked ? <div className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" /> : null}
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2 text-xs">
                                          <span className="text-[var(--fg-4)] shrink-0">#{s.idx ?? '?'}</span>
                                          <span className="font-medium truncate">{clip(s.scene_name, 14) || '（未命名场景）'}</span>
                                          <span className="text-[var(--fg-4)] shrink-0">{s.duration || 5}s</span>
                                        </div>
                                        <div className="text-xs text-[var(--fg-3)] truncate">
                                          {clip(s.camera, 16) || '—'} · {clip([s.visual, s.narration].filter(Boolean).join(' / '), 40) || '—'}
                                        </div>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )
                        );
                      })()}
            </>
            )}
          </ModalBody>
          <ModalFooter className="flex items-center justify-between">
            {shotPicker?.step === 'mode' ? (
              <>
                <Button size="sm" variant="flat" isDisabled={importing} onClick={pickerBackToShots}>上一步</Button>
                <div className="flex gap-2">
                  <Button size="sm" variant="flat" isDisabled={importing} onClick={() => setShotPicker(null)}>取消</Button>
                  <Button size="sm" color="primary" isLoading={importing} isDisabled={!shotPicker?.mode}
                    onClick={confirmShotImport}>开始导入（{shotPicker?.selected?.size || 0}镜）</Button>
                </div>
              </>
            ) : (
              <>
                <Button size="sm" variant="flat" isDisabled={importing} onClick={() => setShotPicker(null)}>取消</Button>
                <Button size="sm" color="primary" isDisabled={!shotPicker?.selected?.size} onClick={pickerGoMode}>下一步：选择模式</Button>
              </>
            )}
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* 导出分镜帧弹窗：每个切镜一帧，可跳到该帧预览或直接导出该帧 */}
      <Modal isOpen={shotRefsOpen} onClose={() => setShotRefsOpen(false)}>
        <ModalContent>
          <ModalHeader>导出分镜帧（{shotRefs.length}）</ModalHeader>
          <ModalBody>
            <div className="text-xs text-[var(--fg-3)] mb-2">每个切镜对应一帧：可先「跳到该帧」预览，再「导出此帧」按当前导出设置输出 PNG</div>
            {shotRefs.length === 0 ? (
              <div className="text-sm text-[var(--fg-3)]">暂无切镜，单镜工程以默认机位第 0 帧为参考</div>
            ) : (
              <div className="space-y-1 max-h-72 overflow-y-auto">
                {shotRefs.map(r => (
                  <div key={r.seq} className="flex items-center gap-2 rounded-lg bg-white/[0.035] p-2 text-sm">
                    <span className="w-6 text-[#22D3EE]">#{r.seq}</span>
                    <span className="flex-1">第 {r.frame} 帧 · {r.camera_name}</span>
                    <button type="button" className="text-xs text-[#22D3EE] hover:underline"
                      onClick={() => { syncFrame(r.frame); setShotRefsOpen(false); }}>跳到该帧</button>
                    <button type="button" className="text-xs text-[#22D3EE] hover:underline"
                      onClick={() => { setShotRefsOpen(false); exportFrame(r.frame); }}>导出此帧</button>
                  </div>
                ))}
              </div>
            )}
          </ModalBody>
          <ModalFooter><Button variant="flat" onClick={() => setShotRefsOpen(false)}>关闭</Button></ModalFooter>
        </ModalContent>
      </Modal>

      {/* AI 助手浮动面板：一句话生成/修改场景 */}
      {aiChatOpen && (
        <div className="absolute top-12 right-3 z-40 w-96 max-h-[70vh] flex flex-col rounded-xl border border-[var(--line-strong)] bg-[var(--panel-2)] shadow-2xl">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--line)]">
            <span className="text-sm font-semibold text-[#C4B5FD]">AI 导演助手</span>
            <span className="text-[10px] text-[var(--fg-3)] flex-1">一句话生成/修改场景</span>
            <button type="button" className="text-[var(--fg-3)] hover:text-[var(--fg)]" onClick={() => setAiChatOpen(false)}>✕</button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-24">
            {aiMessages.length === 0 ? (
              <div className="space-y-2">
                <div className="text-xs text-[var(--fg-3)]">试试这样说：</div>
                {['一个古风庭院，两个角色对峙，主机位正面中景', '加一把剑在主角色旁边', '给机位加一个环绕运镜'].map(s => (
                  <button key={s} type="button" onClick={() => sendAiMessage(s)}
                    className="w-full text-left text-xs rounded-lg bg-[var(--panel-3)] hover:bg-white/[0.09] px-2 py-1.5 text-[var(--fg)]">「{s}」</button>
                ))}
              </div>
            ) : aiMessages.map((m, i) => (
              <div key={i} className={'text-xs rounded-lg px-2 py-1.5 whitespace-pre-wrap ' +
                (m.role === 'user' ? 'bg-[#22D3EE] text-[#0b1b22] ml-6' : 'bg-[var(--panel-3)] text-[var(--fg)] mr-6')}>
                {m.content}
              </div>
            ))}
            {aiBusy && <div className="text-xs text-[var(--fg-3)]">AI 正在生成场景…</div>}
          </div>
          <div className="p-2 border-t border-[var(--line)] flex gap-2">
            <input value={aiInput} onChange={e => setAiInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAiMessage(aiInput); } }}
              placeholder="描述场景或修改要求…" disabled={aiBusy}
              className="flex-1 bg-white/[0.035] border border-[var(--line)] rounded-lg px-2 py-1.5 text-xs text-[var(--fg)] outline-none focus:border-[#A78BFA]" />
            <Button size="sm" color="primary" isLoading={aiBusy} onPress={() => sendAiMessage(aiInput)}>发送</Button>
          </div>
        </div>
      )}
      {loadingOverlay}
      {panoBusyOverlay}
      {/* 高斯场景生成弹框：生成进度 → 完成后询问是否加载 */}
      {gaussianModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div className="w-[420px] max-w-[92vw] rounded-xl border border-[var(--line)] bg-[var(--panel-2)] p-6 shadow-2xl">
            <div className="text-base font-semibold text-[var(--fg)] mb-3">3D 高斯场景</div>
            {gaussianModal.phase === 'generating' && (
              <>
                <div className="text-sm text-[var(--fg-2)] mb-3">{gaussianModal.label}</div>
                <div className="w-full h-2 rounded-full bg-[var(--panel-3)] overflow-hidden">
                  <div className="h-full bg-[#A78BFA] transition-all duration-500" style={{ width: `${gaussianModal.pct || 10}%` }} />
                </div>
                <div className="text-xs text-[var(--fg-4)] mt-3">基于当前分镜的场景参考图用 SHARP 单图重建，选定角度附近更真实；生成结果会缓存复用。</div>
              </>
            )}
            {gaussianModal.phase === 'ready' && (
              <>
                <div className="text-sm text-[var(--fg)] mb-1">已为当前场景生成 3D 高斯场景</div>
                <div className="text-xs text-[var(--fg-3)] mb-4">
                  {gaussianModal.result?.count ? `${(gaussianModal.result.count / 10000).toFixed(1)} 万个高斯点` : '高斯点云'}
                  {gaussianModal.result?.cached ? '（复用已缓存结果）' : ''}。是否加载到当前场景作为背景？
                </div>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="flat" onClick={() => setGaussianModal(null)}>暂不加载</Button>
                  <Button size="sm" color="primary" onClick={confirmLoadGaussian}>加载高斯场景</Button>
                </div>
              </>
            )}
            {gaussianModal.phase === 'error' && (
              <>
                <div className="text-sm text-[var(--danger)] mb-4">{gaussianModal.error}</div>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="flat" onClick={() => setGaussianModal(null)}>关闭</Button>
                  <Button size="sm" color="primary" onClick={() => gaussianModal?.args && generateAndLoadGaussian(gaussianModal.args)}>重试</Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// 场景面板（无选中对象时）：灯光 + 画幅
function ScenePanel({ doc, onLighting, onAspect, onSwapOrientation }) {
  const l = doc.lighting;
  return (
    <div className="space-y-5">
      <div>
        <div className="text-xs text-[var(--fg-3)] mb-2">灯光</div>
        <div className="space-y-3">
          <div>
            <div className="flex justify-between text-xs mb-1"><span>环境光强度</span><span className="text-[#22D3EE]">{(Number(l.ambient_intensity) || 0).toFixed(2)}</span></div>
            <Slider selectedValue={Number(l.ambient_intensity) || 0} min={0} max={4} step={0.05} onChange={v => onLighting({ ambient_intensity: v })} />
          </div>
          <div>
            <div className="flex justify-between text-xs mb-1"><span>主光强度</span><span className="text-[#22D3EE]">{(Number(l.key_intensity) || 0).toFixed(2)}</span></div>
            <Slider selectedValue={Number(l.key_intensity) || 0} min={0} max={4} step={0.05} onChange={v => onLighting({ key_intensity: v })} />
          </div>
          <div>
            <div className="text-xs mb-1">主光方向</div>
            <div className="flex gap-1">
              {['x', 'y', 'z'].map((axis, i) => (
                <NumInput key={axis} caption={axis.toUpperCase()} title={'主光方向 ' + axis.toUpperCase() + '（光照来向）'}
                  value={l.key_direction?.[i] ?? 0}
                  onCommit={v => { const dir = [...(l.key_direction || [0, 0, 0])]; dir[i] = v; onLighting({ key_direction: dir }); }}
                  inputClassName="h-8 w-16" />
              ))}
            </div>
          </div>
        </div>
      </div>
      <div>
        <div className="text-xs text-[var(--fg-3)] mb-2">画幅</div>
        <Select selectedKey={doc.output.aspect_mode} onSelectionChange={k => onAspect(selKey(k))} size="sm" className="w-full bg-white/[0.035]">
          {['auto', '16:9', '4:3', '1:1', '9:16'].map(k => (
            <SelectItem key={k} id={k}>{k === 'auto' ? '自适应' : k}</SelectItem>
          ))}
        </Select>
        <div className="flex gap-2 mt-2">
          <Button size="sm" variant="flat" className="flex-1" onClick={() => onSwapOrientation('landscape')}>横屏</Button>
          <Button size="sm" variant="flat" className="flex-1" onClick={() => onSwapOrientation('portrait')}>竖屏</Button>
        </div>
        <div className="text-xs text-[var(--fg-3)] mt-2">{doc.output.width} × {doc.output.height}</div>
      </div>
    </div>
  );
}

// 关键帧区块：记录当前帧关键帧 + 该对象轨道列表（色块跳帧 / 缓动 / 删除）
function KeyframeSection({ targetId, doc, currentFrame, recordProperty, recordLabel, onRecord, onJump, onRemoveTrack, onRemoveKey, onSetEasing }) {
  const tracks = (doc?.tracks || []).filter(t => t.target_id === targetId);
  console.log('[kf] section', { targetId, total: (doc?.tracks || []).length, matched: tracks.length });
  const duration = doc?.duration_frames || 96;
  return (
    <div className="rounded-lg border border-[var(--line)] p-2 space-y-2">
      <div className="text-xs text-[var(--fg-3)]">关键帧</div>
      <Button size="sm" variant="flat" className="w-full text-[#22D3EE]" onClick={() => onRecord(recordProperty)}>
        ＋ 记录关键帧（{recordLabel}）
      </Button>
      {tracks.length === 0 && (
        <div className="text-xs text-[var(--fg-3)]">暂无轨道。跳到不同帧记录不同值，播放时即插值出动画</div>
      )}
      {tracks.map(t => (
        <div key={t.id} className="rounded-lg bg-white/[0.035] p-2 space-y-1.5">
          <div className="flex items-center gap-1">
            <span className="text-xs flex-1 truncate">{t.property}</span>
            <Select selectedKey={t.keys[0]?.easing || 'linear'} onSelectionChange={k => onSetEasing(targetId, t.property, selKey(k))} size="xs" className="h-6 w-20">
              {['linear', 'smoothstep', 'hold'].map(e => <SelectItem key={e} id={e}>{e}</SelectItem>)}
            </Select>
            <button type="button" className="text-xs text-[#EF4444] hover:underline" onClick={() => onRemoveTrack(targetId, t.property)}>删除</button>
          </div>
          <div className="flex flex-wrap gap-1">
            {t.keys.map(k => (
              <button key={k.frame} type="button" title={`第 ${k.frame} 帧（点击跳帧，右键删除）`}
                className={`w-3.5 h-3.5 rounded-sm border ${currentFrame === k.frame ? 'bg-[#22D3EE] border-white' : 'bg-[#22D3EE]/40 border-[#22D3EE]'}`}
                onClick={() => onJump(k.frame)}
                onContextMenu={e => { e.preventDefault(); onRemoveKey(targetId, t.property, k.frame); }} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// 角色属性面板：改名 / 变换 / 颜色 / 姿态预设 / 26 骨骼参数微调 / 复制删除
function ActorPanel({ actor, onChange, onBeforeChange, onDelete, onDuplicate }) {
  const def = actor.def;
  // 当前生效参数 = 中性基线 + 已保存的覆盖；预设命中时高亮对应选项，否则显示「自定义」
  const params = { ...ACTOR_POSES.neutral, ...(def.pose || {}) };
  const [preset, setPreset] = useState(() => {
    const hit = POSE_PRESET_IDS.find(k => {
      const target = canonicalPose(k);
      return POSE_PARAMETERS.every(([p]) => Math.abs((params[p] || 0) - (target[p] || 0)) < 1e-4);
    });
    return hit || 'custom';
  });
  const [collapsed, setCollapsed] = useState({});
  const toggleGroup = (g) => setCollapsed((c) => ({ ...c, [g]: !c[g] }));

  function applyPreset(name) {
    onBeforeChange?.();
    setPreset(name);
    onChange('pose', { ...ACTOR_POSES[name] });
  }
  function tweak(param, value) {
    setPreset('custom');
    onChange('pose', { ...params, [param]: value });
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Input defaultValue={def.name} size="sm"
          onChange={e => { def.name = e.target.value; }}
          className="flex-1 bg-white/[0.035] border-[var(--line)] text-sm" />
      </div>
      <Vec3Row label="位置" value={actor.model.position} onChange={v => onChange('position', v)}
        hints={['X：左右移动（东 + / 西 -）', 'Y：上下移动（高度，上 + / 下 -，本工具以 Y 为竖直轴）', 'Z：前后移动（画面纵深，+ 朝向初始视角）']} />
      <QuatRow label="旋转" value={actor.model.quaternion} onChange={v => onChange('rotation', v)}
        hints={['X：前俯 / 后仰', 'Y：左右转（朝向）', 'Z：左右侧倾', 'W：旋转量（配合前三项）']} />
      <ScaleRow label="缩放" value={actor.model.scale} onChange={v => onChange('scale', v)} />
      <div>
        <div className="text-xs text-[var(--fg-3)] mb-1">颜色</div>
        <Input type="color" defaultValue={def.color || '#bdbdbd'}
          onChange={e => onChange('color', e.target.value)} className="h-8 w-12 p-0" />
      </div>
      <div>
        <div className="flex items-center justify-between mb-1">
          <div className="text-xs text-[var(--fg-3)]">预设动作（22 种）</div>
          <span className="text-[10px] text-[var(--fg-4)]">{preset === 'custom' ? '自定义' : (POSE_LABELS[preset] || preset)}</span>
        </div>
        <div className="flex flex-wrap gap-1">
          {POSE_PRESET_IDS.map(p => (
            <Chip key={p} variant="flat" size="sm" color={preset === p ? 'primary' : 'default'}
              onClick={() => applyPreset(p)}>{POSE_LABELS[p] || p}</Chip>
          ))}
        </div>
        <div className="text-xs text-[var(--fg-3)] mt-1">点击即套用动作；跳到不同帧选不同姿态，在下方「关键帧」区记录，播放时人物即有动作</div>
      </div>
      {POSE_GROUPS.map(g => (
        <div key={g.title} className="rounded-lg border border-[var(--line)]">
          <button type="button" className="flex w-full items-center justify-between px-2 py-1.5 text-xs text-[var(--fg-3)] hover:bg-white/[0.05]"
            onClick={() => toggleGroup(g.title)}>
            <span>{g.title}</span><span>{collapsed[g.title] ? '▸' : '▾'}</span>
          </button>
          {!collapsed[g.title] && (
            <div className="space-y-1.5 px-2 pb-2">
              {g.params.map(p => (
                <SliderRow key={p} label={p} min={POSE_RANGES[p][0]} max={POSE_RANGES[p][1]}
                  value={params[p] ?? 0} onChange={v => tweak(p, v)} />
              ))}
            </div>
          )}
        </div>
      ))}
      <div className="flex gap-2 pt-1">
        <Button size="sm" variant="flat" className="flex-1" onClick={onDuplicate}>复制角色</Button>
        <Button size="sm" variant="flat" color="danger" className="flex-1" onClick={onDelete}>删除</Button>
      </div>
    </div>
  );
}

// 道具属性面板（mount：手持/背负挂到角色骨骼，角色移动转身自动跟随）
function PropPanel({ prop, actors = [], onChange, onDelete }) {
  const mount = prop.def.mount;
  return (
    <div className="space-y-3">
      <div className="text-sm font-semibold">{prop.def.name}</div>
      {/* 挂载：手持 / 背负 */}
      <div>
        <div className="text-xs text-[var(--fg-3)] mb-1">挂载到角色（手持 / 背负）</div>
        <Select selectedKey={mount ? `${mount.actor_id}|${mount.socket}` : ''} placeholder="自由摆放（不挂载）"
          onSelectionChange={k => {
            const v = String(k);
            if (!v) { delete prop.def.mount; onChange('mount', null); return; }
            const [actorId, socket] = v.split('|');
            prop.def.mount = { actor_id: actorId, socket };
            onChange('mount', prop.def.mount);
          }} size="sm" className="w-full bg-white/[0.035]">
          <SelectItem key="" id="">自由摆放（不挂载）</SelectItem>
          {actors.map(a => MOUNT_SOCKETS.map(s => (
            <SelectItem key={`${a.id}|${s}`} id={`${a.id}|${s}`}>{a.def?.name || a.name || a.id} · {MOUNT_SOCKET_LABELS[s]}</SelectItem>
          )))}
        </Select>
        {mount && <div className="text-[11px] text-[var(--fg-4)] mt-1">挂载中：位置/旋转由角色骨骼决定（移动、转身、摆姿态自动跟随）；缩放仍可调整</div>}
      </div>
      {!mount && <>
        <Vec3Row label="位置" value={prop.model.position} onChange={v => onChange('position', v)}
          hints={['X：左右移动（东 + / 西 -）', 'Y：上下移动（高度，上 + / 下 -，本工具以 Y 为竖直轴）', 'Z：前后移动（画面纵深，+ 朝向初始视角）']} />
        <QuatRow label="旋转" value={prop.model.quaternion} onChange={v => onChange('rotation', v)}
          hints={['X：前俯 / 后仰', 'Y：左右转（朝向）', 'Z：左右侧倾', 'W：旋转量（配合前三项）']} />
      </>}
      <ScaleRow label="缩放" value={prop.model.scale} onChange={v => onChange('scale', v)} />
      <div>
        <div className="text-xs text-[var(--fg-3)] mb-1">颜色</div>
        <Input type="color" defaultValue={prop.def.color || '#bdbdbd'}
          onChange={e => onChange('color', e.target.value)} className="h-8 w-12 p-0" />
      </div>
      <Button size="sm" variant="flat" color="danger" className="w-full" onClick={onDelete}>删除道具</Button>
    </div>
  );
}

// 相机属性面板
const CAMERA_PRESET_LABELS = {
  current: '当前', front_medium: '正面中景', front_close: '正面特写', side_close: '侧面特写',
  over_left: '左后方', over_right: '右后方', high_45: '高45°', low_angle: '低角度', bird: '鸟瞰', dutch: '荷兰角',
};
function CameraPanel({ camera, objects = [], onChange, onTargetChange, onPreset, onCaptureCurrent, onAimActor }) {
  const t = camera.camera_target || { mode: 'point', point: [0, 1, 0] };
  const targetObj = objects.find(o => o.id === t.target_id);
  return (
    <div className="space-y-3">
      <div className="text-sm font-semibold">{camera.name || '相机'}</div>
      <div>
        <div className="text-xs text-[var(--fg-3)] mb-1">机位预设（以第一个角色为主体）</div>
        <div className="flex flex-wrap gap-1">
          {CAMERA_PRESETS.map(p => (
            <Chip key={p} variant="flat" size="sm" onClick={() => onPreset(p)}>{CAMERA_PRESET_LABELS[p] || p}</Chip>
          ))}
        </div>
      </div>
      <div className="flex gap-1">
        <Button size="sm" variant="flat" className="flex-1" onClick={onCaptureCurrent}
          title="把当前编辑视角（拖拽后的相机位姿）写回该机位">取当前视角</Button>
        <Button size="sm" variant="flat" color="primary" className="flex-1" onClick={onAimActor}
          title="保持当前视线方向与拍摄距离，把机位重新对准角色">对准角色</Button>
      </div>
      <Select selectedKey={camera.orientation_mode} onSelectionChange={(k) => { const v = selKey(k); camera.orientation_mode = v; onChange('orientation_mode', v); }} size="sm">
        <SelectItem key="free" id="free">自由视角</SelectItem>
        <SelectItem key="look_at" id="look_at">注视模式</SelectItem>
      </Select>
      {camera.orientation_mode === 'free' ? (
        <QuatRow label="视角旋转" value={camera.rotation || [0, 0, 0, 1]} onChange={v => onChange('rotation', v)} />
      ) : (
        <>
          <div>
            <div className="text-xs text-[var(--fg-3)] mb-1">注视目标</div>
            <Select selectedKey={t.mode} onSelectionChange={k => onTargetChange({ mode: selKey(k) })} size="sm" className="w-full">
              <SelectItem key="point" id="point">空间点</SelectItem>
              <SelectItem key="object" id="object">对象</SelectItem>
              <SelectItem key="bone" id="bone">骨骼</SelectItem>
            </Select>
          </div>
          {t.mode === 'point' && (
            <Vec3Row label="空间点坐标" value={t.point || [0, 1, 0]} onChange={v => onTargetChange({ point: v })} />
          )}
          {(t.mode === 'object' || t.mode === 'bone') && (
            <>
              <div>
                <div className="text-xs text-[var(--fg-3)] mb-1">目标对象</div>
                <Select selectedKey={t.target_id || ''} onSelectionChange={k => onTargetChange({ target_id: selKey(k) })} size="sm" className="w-full">
                  {objects.map(o => <SelectItem key={o.id} id={o.id}>{o.name || o.id}</SelectItem>)}
                </Select>
                {!targetObj && <div className="text-[10px] text-[#F59E0B] mt-1">未找到目标对象，注视将回退到场景中心</div>}
              </div>
              {t.mode === 'bone' && (
                <div>
                  <div className="text-xs text-[var(--fg-3)] mb-1">骨骼名</div>
                  <Input defaultValue={t.bone || ''} size="sm" placeholder="如 head / right_hand"
                    onChange={e => onTargetChange({ bone: e.target.value })} className="bg-white/[0.035] border-[var(--line)]" />
                </div>
              )}
            </>
          )}
        </>
      )}
      <Vec3Row label="位置" value={Array.isArray(camera.position) ? camera.position : (camera._three ? [camera._three.position.x, camera._three.position.y, camera._three.position.z] : [3, 2, 5])} onChange={v => { camera.position = v; onChange('position', v); }} />
      <SliderRow label="焦距 (mm)" min={18} max={120} value={camera.focal_length_mm || 50}
        onChange={v => { camera.focal_length_mm = v; onChange('focal_length_mm', v); }} />
      <SliderRow label="传感器高度 (mm)" min={1} max={100} value={camera.sensor_height_mm || 24}
        onChange={v => { camera.sensor_height_mm = v; onChange('sensor_height_mm', v); }} />
      <SliderRow label="对焦距离 (m)" min={0.2} max={200} step={0.5} value={camera.focus_distance_m || 5}
        onChange={v => { camera.focus_distance_m = v; onChange('focus_distance_m', v); }} />
      <SliderRow label="光圈 f/" min={0} max={32} step={0.1} value={camera.aperture_fstop || 0}
        onChange={v => { camera.aperture_fstop = v; onChange('aperture_fstop', v); }} />
      <SliderRow label="焦点方向 roll (°)" min={-180} max={180} value={camera.roll || 0}
        onChange={v => { camera.roll = v; onChange('roll', v); }} />
      <div className="flex gap-2">
        <div className="flex-1">
          <div className="text-xs text-[var(--fg-3)] mb-1">旁轴 X</div>
          <NumInput title="旁轴 X：投影中心横向偏移（移轴效果）" value={camera.shift_x || 0} precision={2} step={0.01}
            onCommit={v => { camera.shift_x = v; onChange('shift_x', v); }} inputClassName="h-8 w-full" className="w-full" />
        </div>
        <div className="flex-1">
          <div className="text-xs text-[var(--fg-3)] mb-1">旁轴 Y</div>
          <NumInput title="旁轴 Y：投影中心纵向偏移（移轴效果）" value={camera.shift_y || 0} precision={2} step={0.01}
            onCommit={v => { camera.shift_y = v; onChange('shift_y', v); }} inputClassName="h-8 w-full" className="w-full" />
        </div>
      </div>
      <div className="flex gap-2">
        <div className="flex-1">
          <div className="text-xs text-[var(--fg-3)] mb-1">近裁剪</div>
          <NumInput title="近裁剪：比该距离更近的内容不渲染" value={camera.near ?? 0.1} precision={2} step={0.01}
            onCommit={v => { camera.near = v > 0 ? v : 0.1; onChange('near', camera.near); }} inputClassName="h-8 w-full" className="w-full" />
        </div>
        <div className="flex-1">
          <div className="text-xs text-[var(--fg-3)] mb-1">远裁剪</div>
          <NumInput title="远裁剪：比该距离更远的内容不渲染" value={camera.far ?? 100} precision={0} step={1}
            onCommit={v => { camera.far = v; onChange('far', v); }} inputClassName="h-8 w-full" className="w-full" />
        </div>
      </div>
    </div>
  );
}

// 数字输入：本地草稿，失焦/回车才提交。避免受控输入在逐字输入时被夹逼值弹回，
// 也避免每敲一个字符就往撤销栈压一条记录。
function NumberField({ label, value, step, integer = true, className = '', inputClassName = '', onCommit }) {
  const [draft, setDraft] = useState(String(value ?? ''));
  const focusedRef = useRef(false);
  const scrubRef = useRef(null); // Ctrl+拖拽滑动调整
  // 失去焦点后的任何一次重渲染都把草稿对齐到真实值（含被夹逼但未改变的情况）
  if (!focusedRef.current && draft !== String(value ?? '')) setDraft(String(value ?? ''));
  function commit() {
    focusedRef.current = false;
    const n = Number(draft);
    const v = Number.isFinite(n) ? (integer ? Math.round(n) : n) : value;
    setDraft(String(v));
    onCommit(v);
  }
  return (
    <div className={className} title="Ctrl+左右拖拽可滑动调整；↑↓ 微调">
      {label ? <div className="text-xs text-[var(--fg-3)] mb-1">{label}</div> : null}
      <Input type="number" size="sm" step={step} value={draft}
        onFocus={() => { focusedRef.current = true; }}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        onPointerDown={e => {
          if (!(e.ctrlKey || e.metaKey)) return;
          e.preventDefault();
          scrubRef.current = { startX: e.clientX, startVal: Number(draft) || Number(value) || 0 };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
          const s = scrubRef.current;
          if (!s) return;
          const st = step || 1;
          const n = integer ? Math.round(s.startVal + (e.clientX - s.startX) * st) : Number(((s.startVal + (e.clientX - s.startX) * st)).toFixed(2));
          focusedRef.current = true;
          setDraft(String(n));
          onCommit(n);
        }}
        onPointerUp={e => {
          scrubRef.current = null;
          try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 已释放 */ }
        }}
        className={'bg-white/[0.035] border-[var(--line)] text-xs ' + inputClassName} />
    </div>
  );
}

// 运镜属性面板（对齐 reveric 标杆右栏）：区间 / 目标 / 参数方向 + 关联机位参数摘要
function MovePanel({ move, camera, objects, duration, onChange, onDelete, onEditCurve }) {
  const preset = MOVE_PRESETS.find(m => m.id === move.kind);
  const needsTarget = preset?.subject;
  const dir = Array.isArray(move.direction) ? move.direction : [1, 0, 0];
  const isCustom = move.kind === 'custom';
  return (
    <div className="space-y-3">
      <div className="text-sm font-semibold">{MOVE_LABELS[move.kind] || move.kind}</div>
      <div className="text-xs text-[var(--fg-3)]">
        关联机位：{camera?.name || '未找到机位'} · {move.start_frame}–{move.end_frame} 帧
      </div>
      <div className="flex gap-2">
        <NumberField className="flex-1" label="起始帧" value={move.start_frame}
          onCommit={v => onChange({ start_frame: v })} />
        <NumberField className="flex-1" label={`结束帧（≤${duration}）`} value={move.end_frame}
          onCommit={v => onChange({ end_frame: v })} />
      </div>
      {needsTarget && (
        <div>
          <div className="text-xs text-[var(--fg-3)] mb-1">跟随目标对象</div>
          <Select selectedKey={move.target_id || ''} onSelectionChange={k => onChange({ target_id: selKey(k) })} size="sm" className="w-full">
            {objects.map(o => <SelectItem key={o.id} id={o.id}>{o.name || o.id}</SelectItem>)}
          </Select>
        </div>
      )}
      {isCustom ? (
        <>
          {/* 自由曲线：航点编辑 */}
          <div className="rounded-lg border border-[#22D3EE]/40 bg-[#22D3EE]/5 p-2 space-y-2">
            <div className="flex items-center gap-1">
              <span className="text-xs text-[#22D3EE] font-medium flex-1">曲线航点（{(move.points || []).length} 个）</span>
              <Button size="sm" variant="flat" color="primary" onClick={() => onEditCurve?.(move.id)}>场景点选</Button>
            </div>
            <div className="space-y-1">
              {(move.points || []).map((pt, i) => (
                <div key={i} className="flex items-center gap-1 text-[11px]">
                  <span className="w-5 text-center text-[var(--fg-4)]">{i + 1}</span>
                  <span className="flex-1 font-mono text-[var(--fg-3)] truncate">
                    [{pt.map(v => Number(v).toFixed(1)).join(', ')}]
                  </span>
                  <button type="button" className="text-[#EF4444] hover:underline"
                    onClick={() => { const a = move.points.filter((_, j) => j !== i); onChange({ points: a }); }}>删</button>
                </div>
              ))}
              {(move.points || []).length < 2 && (
                <div className="text-[10px] text-[var(--fg-4)]">至少 2 个航点才能生成曲线，点「场景点选」在视口依次点击</div>
              )}
            </div>
            <div>
              <div className="text-xs text-[var(--fg-3)] mb-1">运动函数</div>
              <Select selectedKey={move.motion || 'linear'} onSelectionChange={k => onChange({ motion: selKey(k) })} size="sm" className="w-full">
                {Object.entries(MOTION_LABEL).map(([v, label]) => <SelectItem key={v} id={v}>{label}（{v}）</SelectItem>)}
              </Select>
            </div>
            <div className="text-[10px] text-[var(--fg-4)]">
              相机沿曲线飞行（Catmull-Rom 样条 + 弧长均匀采样），运动函数控制加减速节奏。
            </div>
          </div>
          {/* 注视目标关键帧（可选）：帧 → 空间点，播放时相机注视点随帧插值 */}
          <div className="rounded-lg border border-[var(--line)] p-2 space-y-1">
            <div className="flex items-center gap-1">
              <span className="text-xs text-[var(--fg-3)] flex-1">注视目标关键帧（可选，{(move.target_keys || []).length} 个）</span>
              <Button size="sm" variant="flat" onClick={() => {
                const tk = [...(move.target_keys || []), { frame: move.start_frame, target: [0, 1, 0] }];
                onChange({ target_keys: tk });
              }}>＋ 添加</Button>
            </div>
            {(move.target_keys || []).map((k, i) => (
              <div key={i} className="flex items-center gap-1 text-[11px]">
                <NumberField className="w-16" label="帧" value={k.frame}
                  onCommit={v => { const a = [...(move.target_keys || [])]; a[i] = { ...a[i], frame: v }; onChange({ target_keys: a }); }} />
                <NumberField className="w-16" label="X" value={k.target?.[0] ?? 0} integer={false}
                  onCommit={v => { const a = [...(move.target_keys || [])]; a[i] = { ...a[i], target: [v, a[i].target?.[1] ?? 0, a[i].target?.[2] ?? 0] }; onChange({ target_keys: a }); }} />
                <NumberField className="w-16" label="Y" value={k.target?.[1] ?? 0} integer={false}
                  onCommit={v => { const a = [...(move.target_keys || [])]; a[i] = { ...a[i], target: [a[i].target?.[0] ?? 0, v, a[i].target?.[2] ?? 0] }; onChange({ target_keys: a }); }} />
                <NumberField className="w-16" label="Z" value={k.target?.[2] ?? 0} integer={false}
                  onCommit={v => { const a = [...(move.target_keys || [])]; a[i] = { ...a[i], target: [a[i].target?.[0] ?? 0, a[i].target?.[1] ?? 0, v] }; onChange({ target_keys: a }); }} />
                <button type="button" className="text-[#EF4444] hover:underline"
                  onClick={() => { const a = (move.target_keys || []).filter((_, j) => j !== i); onChange({ target_keys: a }); }}>删</button>
              </div>
            ))}
            <div className="text-[10px] text-[var(--fg-4)]">相机在关键帧之间线性注视不同空间点；不设则沿用机位注视目标</div>
          </div>
        </>
      ) : (
        <div>
          <div className="text-xs text-[var(--fg-3)] mb-1">参数方向 [x, y, z]</div>
          <div className="flex gap-1">
            {[0, 1, 2].map(i => (
              <NumberField key={i} className="w-20" inputClassName="text-center" step="0.1" integer={false} value={dir[i]}
                onCommit={v => { const a = [...dir]; a[i] = v; onChange({ direction: a }); }} />
            ))}
          </div>
          <div className="text-[10px] text-[var(--fg-4)] mt-1">运镜运动的空间方向；留默认即沿镜头轴向</div>
        </div>
      )}
      <div className="rounded-lg border border-[var(--line)] p-2 space-y-1">
        <div className="text-xs text-[#22D3EE] mb-1">关联机位参数</div>
        <ParamRow label="位置" value={(camera?.position || []).map(v => Number(v).toFixed(2)).join(', ') || '—'} />
        <ParamRow label="焦距" value={(camera?.focal_length_mm || '—') + ' mm'} />
        <ParamRow label="对焦距离" value={(camera?.focus_distance_m || '—') + ' m'} />
        <ParamRow label="光圈" value={'f/' + (camera?.aperture_fstop ?? '—')} />
        <ParamRow label="旁轴" value={`${camera?.shift_x || 0}, ${camera?.shift_y || 0}`} />
        <ParamRow label="传感器高度" value={(camera?.sensor_height_mm || '—') + ' mm'} />
        <ParamRow label="近/远裁剪" value={`${camera?.near ?? 0.1} / ${camera?.far ?? 100}`} />
        <ParamRow label="运动" value={MOVE_LABELS[move.kind] || move.kind} />
      </div>
      <Button size="sm" variant="flat" color="danger" className="w-full" onClick={onDelete}>删除运镜</Button>
    </div>
  );
}
function ParamRow({ label, value }) {
  return <div className="flex justify-between text-[11px]"><span className="text-[var(--fg-3)]">{label}</span><span className="text-[var(--fg)]">{value}</span></div>;
}

// 通用组件
// 兼容 three Vector3/Quaternion（x,y,z,w）与普通数组，统一读成数组
function asArray(value, len, fallback) {
  if (Array.isArray(value) && value.length === len) return value;
  if (value && typeof value === 'object') {
    const keys = len === 4 ? ['x', 'y', 'z', 'w'] : ['x', 'y', 'z'];
    if (keys.every(k => typeof value[k] === 'number')) return keys.map(k => value[k]);
  }
  return fallback;
}

// 数字微调输入：本地草稿态解决受控输入逐字输入被格式化弹回的问题（显示 0.00 但实际已写入）。
// 输入中显示原始草稿，合法数值实时上抛（场景即时更新），失焦/回车后回显格式化值；
// 上/下按钮按 step 微调，键盘 ↑↓ 同效；按住 Ctrl/⌘ + 鼠标左右拖拽可连续滑动调整；
// caption 显示轴名，title 提示该轴含义。
function NumInput({ value, onCommit, step = 0.1, precision = 2, caption, title, inputClassName = '', className = '', disabled = false }) {
  const [draft, setDraft] = useState(null); // null = 未在编辑，显示外部格式化值
  const scrubRef = useRef(null); // { startX, startVal }：Ctrl+拖拽滑动调整
  const fmt = (v) => Number(v ?? 0).toFixed(precision);
  const nudge = (dir) => {
    if (disabled) return;
    const n = Number((Number(value ?? 0) + dir * step).toFixed(precision));
    onCommit(n);
    setDraft(null);
  };
  const hint = (title ? title + '；' : '') + 'Ctrl+左右拖拽可滑动调整；↑↓ 微调';
  return (
    <span className={'flex flex-col items-center gap-0.5 ' + className} title={hint}>
      <button type="button" tabIndex={-1} aria-label={(title || caption || '') + '增加'} disabled={disabled}
        onClick={() => nudge(1)}
        className={'w-full h-3.5 rounded-t-md text-[9px] leading-none select-none ' + (disabled
          ? 'bg-white/[0.02] text-[var(--fg-4)] cursor-not-allowed'
          : 'bg-white/[0.05] text-[var(--fg-3)] hover:bg-white/[0.12] hover:text-[var(--fg)]')}>▲</button>
      <input
        type="text" inputMode="decimal" spellCheck={false} disabled={disabled}
        value={draft != null ? draft : fmt(value)}
        onFocus={(e) => { setDraft(String(parseFloat(fmt(value)))); requestAnimationFrame(() => e.target.select()); }}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = parseFloat(e.target.value);
          if (Number.isFinite(n)) onCommit(n); // 合法数值实时写回（草稿不受影响，不会弹回）
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'ArrowUp') { e.preventDefault(); nudge(step); }
          if (e.key === 'ArrowDown') { e.preventDefault(); nudge(-step); }
        }}
        onPointerDown={(e) => {
          if (disabled || !(e.ctrlKey || e.metaKey)) return;
          e.preventDefault(); // 阻止聚焦/选中文字，进入滑动调整模式
          scrubRef.current = { startX: e.clientX, startVal: Number(value ?? 0) };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const s = scrubRef.current;
          if (!s) return;
          const n = Number((s.startVal + (e.clientX - s.startX) * step).toFixed(precision));
          if (n !== Number(value ?? 0)) onCommit(n);
        }}
        onPointerUp={(e) => {
          scrubRef.current = null;
          try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 已释放 */ }
        }}
        className={'w-full rounded-md border border-[var(--line)] bg-white/[0.035] text-center text-[12px] text-[var(--fg)] transition-colors hover:border-[var(--line-strong)] focus:border-[color-mix(in_srgb,var(--accent)_55%,transparent)] focus:outline-none disabled:opacity-50 ' + inputClassName}
      />
      <button type="button" tabIndex={-1} aria-label={(title || caption || '') + '减少'} disabled={disabled}
        onClick={() => nudge(-1)}
        className={'w-full h-3.5 rounded-b-md text-[9px] leading-none select-none ' + (disabled
          ? 'bg-white/[0.02] text-[var(--fg-4)] cursor-not-allowed'
          : 'bg-white/[0.05] text-[var(--fg-3)] hover:bg-white/[0.12] hover:text-[var(--fg)]')}>▼</button>
      {caption ? <span className="text-[9px] leading-none text-[var(--fg-4)] select-none">{caption}</span> : null}
    </span>
  );
}

function Vec3Row({ label, value, onChange, hints }) {
  const arr = asArray(value, 3, [0, 0, 0]);
  const axes = ['X', 'Y', 'Z'];
  const defs = hints || ['X：左右移动（东 + / 西 -）', 'Y：上下移动（高度，上 + / 下 -，本工具以 Y 为竖直轴）', 'Z：前后移动（画面纵深，+ 朝向初始视角）'];
  return (
    <div>
      <div className="text-xs text-[var(--fg-3)] mb-1">{label}</div>
      <div className="flex gap-1">
        {[0, 1, 2].map(i => (
          <NumInput key={i} caption={axes[i]} title={label + ' ' + defs[i]}
            value={arr[i]} onCommit={v => { const a = [...arr]; a[i] = v; onChange(a); }}
            inputClassName="h-8 w-16" />
        ))}
      </div>
    </div>
  );
}

// 缩放滑块：统一放大/缩小（三轴同步），下方保留三轴数值微调；覆盖所有角色与道具
function ScaleRow({ label = '缩放', value, onChange }) {
  const arr = asArray(value, 3, [1, 1, 1]);
  const uniform = (Number(arr[0]) + Number(arr[1]) + Number(arr[2])) / 3;
  return (
    <div>
      <div className="flex justify-between text-xs text-[var(--fg-3)] mb-1">
        <span>{label}</span><span>×{uniform.toFixed(2)}</span>
      </div>
      <Slider min={0.2} max={3} step={0.05} value={Math.min(3, Math.max(0.2, uniform))}
        onChange={v => onChange([v, v, v])} />
      <div className="flex gap-1 mt-1">
        {[0, 1, 2].map(i => (
          <Input key={i} type="number" step="0.1" value={Number(arr[i] || 0).toFixed(2)}
            onChange={e => { const v = [...arr]; v[i] = parseFloat(e.target.value) || 0; onChange(v); }}
            className="h-7 w-16 bg-white/[0.035] border-[var(--line)] text-xs text-center" />
        ))}
      </div>
    </div>
  );
}

function QuatRow({ label, value, onChange, hints }) {
  const arr = asArray(value, 4, [0, 0, 0, 1]);
  const axes = ['X', 'Y', 'Z', 'W'];
  const defs = hints || ['X 轴分量', 'Y 轴分量', 'Z 轴分量', 'W 旋转量'];
  return (
    <div>
      <div className="text-xs text-[var(--fg-3)] mb-1">{label}</div>
      <div className="flex gap-1">
        {[0, 1, 2, 3].map(i => (
          <NumInput key={i} caption={axes[i]} title={label + '（四元数）' + defs[i]}
            value={arr[i]} precision={3} step={0.05}
            onCommit={v => { const a = [...arr]; a[i] = v; onChange(a); }}
            inputClassName="h-8 w-14" />
        ))}
      </div>
      <div className="text-[10px] text-[var(--fg-4)] mt-1">旋转为四元数；小步微调观察朝向即可，不建议整段手输</div>
    </div>
  );
}

function SliderRow({ label, min, max, step = 1, value, onChange }) {
  return (
    <div>
      <div className="flex justify-between text-xs text-[var(--fg-3)] mb-1">
        <span>{label}</span><span>{value?.toFixed(1)}</span>
      </div>
      <Slider min={min} max={max} step={step} value={value} onChange={(v) => onChange(v)} />
    </div>
  );
}

// ── 新建路径 tab ──────────────────────────────────────────────
// 左列：路径表单（绑定对象/类型/运动函数/帧区间）
// 中央：点选视口（waypoints 寻路时点击地面添加航点）
// 右列：航点列表（waypoints 实时显示已点航点）
// 非 waypoints：表单提交即创建；waypoints：提交后进入中央点选，≥2 航点后「完成」生成
function NewPathTab({ doc, objects, duration, pathPick, onCancelPick, onFinishPick, onPickStart, onCreated, onBack }) {
  const [form, setForm] = useState(() => ({
    targetId: objects[0]?.id || '',
    kind: 'line',
    motion: 'linear',
    start: [0, 0, 0],
    end: [3, 0, 0],
    startFrame: 0,
    endFrame: Math.min(48, duration || 96),
  }));
  // 对象列表变化（新添加角色/道具）时补默认绑定
  useEffect(() => {
    if (!form.targetId && objects.length > 0) setForm(f => ({ ...f, targetId: objects[0].id }));
  }, [objects.length]);
  const set = (patch) => setForm(f => ({ ...f, ...patch }));
  const header = (
    <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--line)] bg-white/[0.035] shrink-0 pointer-events-auto">
      <Button size="sm" variant="flat" onClick={onBack}>← 返回</Button>
      <span className="text-sm font-medium">新建行动路径</span>
      <span className="text-xs text-[var(--fg-3)]">（{objects.length} 个对象可绑定）</span>
    </div>
  );
  const formCol = (
    <div className="w-72 border-r border-[var(--line)] overflow-y-auto p-4 shrink-0 pointer-events-auto">
      <PathForm form={form} objects={objects} duration={duration} set={set}
        onSubmit={() => {
          if (!form.targetId) { toast.error('请先选择要绑定路径的对象'); return; }
          if (form.kind === 'waypoints') {
            onPickStart({ targetId: form.targetId, motion: form.motion, startFrame: form.startFrame, endFrame: form.endFrame });
          } else {
            onCreated({ targetId: form.targetId, kind: form.kind, motion: form.motion,
              start: form.start, end: form.end, startFrame: form.startFrame, endFrame: form.endFrame });
          }
        }} />
    </div>
  );

  // waypoints 且未点选：表单 + 占位提示
  if (form.kind === 'waypoints' && !pathPick) {
    return (
      <div className="flex-1 min-w-0 flex flex-col bg-[var(--bg)] relative z-10">
        {header}
        <div className="flex flex-1 overflow-hidden">
          {formCol}
          <div className="flex-1 flex items-center justify-center text-[var(--fg-4)] text-sm px-6 text-center pointer-events-none">
            选好绑定对象与运动函数后点击「去场景点选路径点」，再到中央地面依次点击航点（≥2 个）
          </div>
        </div>
      </div>
    );
  }

  // waypoints 点选中：中央视口 + 右列航点列表
  // 注意：面板层要盖在常驻 canvas 之上（canvas 是绝对定位），中央区（无背景）pointer-events-none 把点击透传给 canvas
  if (form.kind === 'waypoints' && pathPick) {
    return (
      <div className="flex-1 min-w-0 flex flex-col bg-[var(--bg)] relative z-10 pointer-events-none">
        {header}
        <div className="flex flex-1 overflow-hidden">
          {formCol}
          {/* 中央点选视口：透明穿透点击到常驻 canvas（事件由父组件统一挂载） */}
          <div className="flex-1 relative min-w-0 pointer-events-none">
            {pathPick && (
              <div className="absolute top-2 left-2 rounded-lg bg-[var(--panel-2)] border border-[var(--line)] p-2 space-y-1 max-w-56 z-10 pointer-events-auto">
                <div className="text-[11px]">寻路点选：已点 {pathPick.points.length} 个（≥2 可完成）<br /><span className="text-[var(--fg-4)]">点击地面依次添加航点，拖拽可转视角</span></div>
                <div className="flex gap-1">
                  <Button size="sm" variant="flat" color="primary" isDisabled={pathPick.points.length < 2} onClick={onFinishPick}>完成</Button>
                  <Button size="sm" variant="flat" onClick={onCancelPick}>取消</Button>
                </div>
              </div>
            )}
          </div>
          {/* 右列：航点列表 */}
          <div className="w-64 border-l border-[var(--line)] overflow-y-auto p-3 shrink-0 pointer-events-auto">
            <div className="text-xs text-[var(--fg-3)] mb-2">航点列表（{pathPick?.points.length || 0}）</div>
            {(pathPick?.points || []).length === 0 && (
              <div className="text-xs text-[var(--fg-4)]">点击中央地面依次添加航点</div>
            )}
            {(pathPick?.points || []).map((p, i) => (
              <div key={i} className="flex items-center gap-2 text-xs bg-white/[0.035] rounded-lg px-2 py-1 mb-1">
                <span className="w-5 text-center text-[#22D3EE] font-medium">{i + 1}</span>
                <span className="flex-1 truncate">x:{(p[0] ?? 0).toFixed(1)} y:{(p[1] ?? 0).toFixed(1)} z:{(p[2] ?? 0).toFixed(1)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // 几何路径：表单 + 场景占位
  return (
    <div className="flex-1 min-w-0 flex flex-col bg-[var(--bg)] relative z-10">
      {header}
      <div className="flex flex-1 overflow-hidden">
        {formCol}
        <div className="flex-1 pointer-events-none" />
      </div>
    </div>
  );
}

// 路径表单（新建路径 tab 左列；字段与旧 PathModal 一致）
function PathForm({ form, objects, duration, set, onSubmit }) {
  const vec = (label, v, key) => (
    <div>
      <div className="text-xs text-[var(--fg-3)] mb-1">{label}</div>
      <div className="flex gap-1">
        {['X', 'Y', 'Z'].map((ax, i) => (
          <NumInput key={ax} caption={ax} title={label + ' ' + ax}
            value={v[i]} precision={1} step={0.5}
            onCommit={val => { const a = [...v]; a[i] = val; set({ [key]: a }); }}
            inputClassName="h-8 w-20" />
        ))}
      </div>
    </div>
  );
  return (
    <div className="space-y-3">
      <div>
        <div className="text-xs text-[var(--fg-3)] mb-1">绑定对象</div>
        <Select selectedKey={form.targetId} onSelectionChange={k => set({ targetId: selKey(k) })} size="sm" className="w-full bg-white/[0.035]">
          {objects.map(o => <SelectItem key={o.id} id={o.id}>{o.name || o.id}</SelectItem>)}
        </Select>
      </div>
      <div>
        <div className="text-xs text-[var(--fg-3)] mb-1">路径类型</div>
        {/* 一级：路径模式（现在的 WAYPOINT 多点寻路）/ 常规模式（其他三种几何路径） */}
        <Select
          selectedKey={form.kind === 'waypoints' ? 'path' : 'normal'}
          onSelectionChange={k => {
            const key = selKey(k);
            if (key === 'path') set({ kind: 'waypoints' });
            else set({ kind: form.kind === 'waypoints' ? 'line' : form.kind });
          }}
          size="sm" className="w-full bg-white/[0.035]" aria-label="路径模式">
          <SelectItem key="path" id="path">路径模式（WAYPOINT）</SelectItem>
          <SelectItem key="normal" id="normal">常规模式</SelectItem>
        </Select>
        {/* 二级：常规模式下选直线 / 圆形 / 矩形 */}
        {form.kind !== 'waypoints' && (
          <Select
            selectedKey={form.kind}
            onSelectionChange={k => set({ kind: selKey(k) })}
            size="sm" className="w-full bg-white/[0.035] mt-2" aria-label="常规路径形状">
            <SelectItem key="line" id="line">直线（line）</SelectItem>
            <SelectItem key="circle" id="circle">圆形（circle）</SelectItem>
            <SelectItem key="rectangle" id="rectangle">矩形（rectangle）</SelectItem>
          </Select>
        )}
      </div>
      <div>
        <div className="text-xs text-[var(--fg-3)] mb-1">运动函数</div>
        <Select selectedKey={form.motion} onSelectionChange={k => set({ motion: selKey(k) })} size="sm" className="w-full bg-white/[0.035]">
          {Object.entries(MOTION_LABEL).map(([v, label]) => <SelectItem key={v} id={v}>{label}（{v}）</SelectItem>)}
        </Select>
      </div>
      {form.kind !== 'waypoints' && (<>
        {vec('起点 [x, y, z]', form.start, 'start')}
        {vec('终点 [x, y, z]', form.end, 'end')}
      </>)}
      <div className="flex gap-3">
        <div className="flex-1">
          <div className="text-xs text-[var(--fg-3)] mb-1">起始帧</div>
          <NumInput title="路径生效起始帧" value={form.startFrame} precision={0} step={1}
            onCommit={v => set({ startFrame: Math.max(0, Math.round(v)) })}
            inputClassName="h-8 w-full" className="w-full" />
        </div>
        <div className="flex-1">
          <div className="text-xs text-[var(--fg-3)] mb-1">结束帧（≤{duration}）</div>
          <NumInput title="路径生效结束帧" value={form.endFrame} precision={0} step={1}
            onCommit={v => set({ endFrame: Math.min(duration, Math.max(1, Math.round(v))) })}
            inputClassName="h-8 w-full" className="w-full" />
        </div>
      </div>
      <div className="text-xs text-[var(--fg-4)]">
        {form.kind === 'waypoints'
          ? 'waypoints 寻路：提交后到中央地面依次点击航点（≥2 个），「完成」即生成。'
          : '播放时对象在该帧区间内沿路径移动，运动函数控制加减速节奏。'}
      </div>
      <Button size="sm" color="primary" className="w-full" onClick={onSubmit}>
        {form.kind === 'waypoints' ? '去场景点选路径点' : '创建路径'}
      </Button>
    </div>
  );
}

// ── 路径整页管理 ──────────────────────────────────────────────
// 左侧路径列表 + 右侧路径详情编辑器，替代窄侧栏的简陋列表
function PathPage({ doc, objects, paths, selectedId, onSelect, showPaths, onToggleShow, onCreate, onDelete, onUpdate, onPickWaypoints, onBack }) {
  const [search, setSearch] = useState('');
  const selected = paths.find(p => p.id === selectedId) || null;
  const filtered = paths.filter(p => {
    if (!search) return true;
    const target = objects.find(o => o.id === p.target_id);
    const name = target?.name || p.target_id || '';
    return name.toLowerCase().includes(search.toLowerCase()) || p.kind.includes(search.toLowerCase());
  });

  return (
    <div className="flex-1 min-w-0 flex flex-col bg-[var(--bg)] relative z-10">
      {/* 顶栏 */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--line)] bg-white/[0.035] shrink-0">
        <Button size="sm" variant="flat" onClick={onBack}>← 返回视口</Button>
        <span className="text-sm font-medium">行动路径管理</span>
        <span className="text-xs text-[var(--fg-3)]">（{paths.length}）</span>
        <div className="flex-1" />
        <Button size="sm" variant="flat" color={showPaths ? 'primary' : 'default'} onClick={onToggleShow}>
          {showPaths ? '隐藏路径线' : '显示路径线'}
        </Button>
        <Button size="sm" variant="flat" color="primary" onClick={onCreate}>＋ 新建路径</Button>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* 左列：路径列表 */}
        <div className="w-72 border-r border-[var(--line)] flex flex-col shrink-0">
          <div className="px-2 py-2">
            <Input placeholder="搜索路径/对象" size="sm" className="w-full bg-white/[0.035] border-[var(--line)]"
              value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-1">
            {filtered.length === 0 && <div className="text-xs text-[var(--fg-4)] text-center py-8">暂无路径，点击右上角「新建路径」</div>}
            {filtered.map(p => {
              const target = objects.find(o => o.id === p.target_id);
              const isSel = p.id === selectedId;
              return (
                <div key={p.id}
                  className={'flex items-center gap-1 rounded-lg px-2 py-1.5 cursor-pointer text-xs ' +
                    (isSel ? 'bg-[#22D3EE]/20 border border-[#22D3EE]/40' : 'hover:bg-white/[0.06] border border-transparent')}
                  onClick={() => onSelect(isSel ? null : p.id)}>
                  <span className="flex-1 truncate">
                    {p.kind === 'waypoints' ? `寻路×${(p.points || []).length}` : p.kind}
                    {' · '}{MOTION_LABEL[p.motion] || '匀速'}
                    {' · '}{target?.name || p.target_id?.slice(0, 6) || '?'}
                    {' · '}{p.start_frame}-{p.end_frame}帧
                  </span>
                  <button type="button" className="text-[#EF4444] hover:underline shrink-0"
                    onClick={(e) => { e.stopPropagation(); onDelete(p.id); if (isSel) onSelect(null); }}>删</button>
                </div>
              );
            })}
          </div>
        </div>

        {/* 右列：路径详情编辑器 */}
        <div className="flex-1 overflow-y-auto p-4">
          {!selected ? (
            <div className="text-center text-[var(--fg-4)] text-sm mt-20">
              <div className="text-3xl mb-3">🛤️</div>
              从左侧选择一条路径查看详情，或点击「新建路径」创建
            </div>
          ) : (
            <PathDetail path={selected} objects={objects} duration={doc?.duration_frames || 96}
              onUpdate={onUpdate} onDelete={onDelete} onPickWaypoints={onPickWaypoints} />
          )}
        </div>
      </div>
    </div>
  );
}

// 路径详情编辑器
function PathDetail({ path, objects, duration, onUpdate, onDelete, onPickWaypoints }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ ...path });
  const target = objects.find(o => o.id === path.target_id);
  // path 外部变化时重置 draft（保存/删除后重新渲染）
  useEffect(() => { setDraft({ ...path }); setEditing(false); }, [path.id, path.start_frame, path.end_frame, path.motion, path.kind, path.target_id]);
  const draftTarget = objects.find(o => o.id === draft.target_id);

  function save() {
    const patch = {};
    // 只提交有变化的字段
    for (const k of ['target_id', 'kind', 'motion', 'start_frame', 'end_frame', 'start', 'end', 'points']) {
      if (JSON.stringify(draft[k]) !== JSON.stringify(path[k])) patch[k] = draft[k];
    }
    if (Object.keys(patch).length > 0) onUpdate(path.id, patch);
    setEditing(false);
  }

  function reset() { setDraft({ ...path }); setEditing(false); }

  const vecInput = (label, v, key) => (
    <div>
      <div className="text-xs text-[var(--fg-3)] mb-1">{label}</div>
      <div className="flex gap-1">
        {['X', 'Y', 'Z'].map((ax, i) => (
          <NumInput key={ax} caption={ax} title={label + ' ' + ax}
            value={v[i]} precision={1} step={0.5} disabled={!editing}
            onCommit={val => { const a = [...v]; a[i] = val; setDraft({ ...draft, [key]: a }); }}
            inputClassName="h-8 w-20" />
        ))}
      </div>
    </div>
  );

  return (
    <div className="max-w-xl mx-auto space-y-4">
      {/* 标题 */}
      <div className="flex items-center gap-2">
        <span className="text-base font-medium">
          {path.kind === 'waypoints' ? `寻路 ×${(path.points || []).length}` : path.kind === 'line' ? '直线路径' : path.kind === 'circle' ? '圆形路径' : path.kind === 'rectangle' ? '矩形路径' : path.kind}
        </span>
        {!editing ? (
          <Button size="sm" variant="flat" onClick={() => setEditing(true)}>编辑</Button>
        ) : (
          <>
            <Button size="sm" variant="flat" color="primary" onClick={save}>保存</Button>
            <Button size="sm" variant="flat" onClick={reset}>取消</Button>
          </>
        )}
        <div className="flex-1" />
        <Button size="sm" variant="flat" color="danger" onClick={() => { onDelete(path.id); }}>删除路径</Button>
      </div>

      {/* 基本信息 */}
      <div className="space-y-3 bg-white/[0.035] rounded-lg p-4">
        {/* 绑定对象 */}
        <div>
          <div className="text-xs text-[var(--fg-3)] mb-1">绑定对象</div>
          <Select selectedKey={draft.target_id} onSelectionChange={k => setDraft({ ...draft, target_id: selKey(k) })}
            size="sm" className="w-full bg-white/[0.035] border-[var(--line)]" disabled={!editing}>
            {objects.map(o => <SelectItem key={o.id} id={o.id}>{o.name || o.id}</SelectItem>)}
          </Select>
          {!editing && <span className="text-xs text-[var(--fg-4)] mt-1">{target?.name || '未绑定'}</span>}
        </div>

        {/* 运动函数 */}
        <div>
          <div className="text-xs text-[var(--fg-3)] mb-1">运动函数</div>
          <Select selectedKey={draft.motion} onSelectionChange={k => setDraft({ ...draft, motion: selKey(k) })}
            size="sm" className="w-full bg-white/[0.035] border-[var(--line)]" disabled={!editing}>
            {Object.entries(MOTION_LABEL).map(([v, label]) => <SelectItem key={v} id={v}>{label}（{v}）</SelectItem>)}
          </Select>
        </div>

        {/* 帧区间 */}
        <div className="flex gap-3">
          <div className="flex-1">
            <div className="text-xs text-[var(--fg-3)] mb-1">起始帧</div>
            <NumInput title="路径生效起始帧" value={draft.start_frame} precision={0} step={1} disabled={!editing}
              onCommit={v => setDraft({ ...draft, start_frame: Math.max(0, Math.round(v)) })}
              inputClassName="h-8 w-full" className="w-full" />
          </div>
          <div className="flex-1">
            <div className="text-xs text-[var(--fg-3)] mb-1">结束帧（≤{duration}）</div>
            <NumInput title="路径生效结束帧" value={draft.end_frame} precision={0} step={1} disabled={!editing}
              onCommit={v => setDraft({ ...draft, end_frame: Math.min(duration, Math.max(draft.start_frame + 1, Math.round(v))) })}
              inputClassName="h-8 w-full" className="w-full" />
          </div>
        </div>
      </div>

      {/* 路径几何 */}
      {path.kind === 'waypoints' ? (
        <div className="space-y-3 bg-white/[0.035] rounded-lg p-4">
          <div className="text-xs text-[var(--fg-3)]">寻路点（{draft.points?.length || 0} 个，≥2 可用）</div>
          {/* 路径点列表 */}
          <div className="space-y-1">
            {(draft.points || []).map((pt, i) => (
              <div key={i} className="flex items-center gap-2 text-xs">
                <span className="w-6 text-[var(--fg-4)]">{i + 1}.</span>
                <span className="flex-1 font-mono">
                  [{pt[0].toFixed(1)}, {pt[1].toFixed(1)}, {pt[2].toFixed(1)}]
                </span>
                {editing && (
                  <button type="button" className="text-[#EF4444] hover:underline"
                    onClick={() => setDraft({ ...draft, points: draft.points.filter((_, j) => j !== i) })}>删</button>
                )}
              </div>
            ))}
            {(draft.points || []).length === 0 && <div className="text-xs text-[var(--fg-4)]">暂无路径点</div>}
          </div>
          {/* 手动添加点（编辑模式） */}
          {editing && (
            <div className="flex gap-1">
              <Input type="number" step="0.5" size="sm" className="w-16 bg-white/[0.035] border-[var(--line)] text-center"
                placeholder="X" onChange={e => {}} />
              <Input type="number" step="0.5" size="sm" className="w-16 bg-white/[0.035] border-[var(--line)] text-center"
                placeholder="Y" onChange={e => {}} />
              <Input type="number" step="0.5" size="sm" className="w-16 bg-white/[0.035] border-[var(--line)] text-center"
                placeholder="Z" onChange={e => {}} />
              <Button size="sm" variant="flat" onClick={() => {
                // 手动添加需要坐标输入，这里简化为提示用户去场景点选
                setDraft({ ...draft, points: [...(draft.points || []), [0, 0, 0]] });
              }}>+ 添加</Button>
            </div>
          )}
          {/* 去场景点选 */}
          {!editing && (
            <Button size="sm" variant="flat" color="primary"
              onClick={() => onPickWaypoints({ targetId: draft.target_id, motion: draft.motion, points: draft.points || [], startFrame: draft.start_frame, endFrame: draft.end_frame })}>
              去场景点选路径点
            </Button>
          )}
          <div className="text-xs text-[var(--fg-4)]">
            在 3D 视口地面依次点击添加路径点（≥2 个），拖拽可转视角，完成后自动回到此页。
          </div>
        </div>
      ) : (
        <div className="space-y-3 bg-white/[0.035] rounded-lg p-4">
          <div className="text-xs text-[var(--fg-3)] mb-2">
            {path.kind === 'line' ? '直线：从起点到终点' :
             path.kind === 'circle' ? '圆形：以起终点连线为直径' :
             path.kind === 'rectangle' ? '矩形：以起终点为对角' : path.kind}
          </div>
          {vecInput('起点 [x, y, z]', draft.start || [0, 0, 0], 'start')}
          {vecInput('终点 [x, y, z]', draft.end || [0, 0, 0], 'end')}
        </div>
      )}

      {/* 路径预览信息 */}
      <div className="text-xs text-[var(--fg-4)] space-y-1">
        <div>路径 ID: <span className="font-mono">{path.id.slice(0, 8)}…</span></div>
        <div>采样方式: 弧长参数化 + {MOTION_LABEL[path.motion] || '匀速'}</div>
        <div>帧区间: {path.start_frame} → {path.end_frame}（{(path.end_frame - path.start_frame)} 帧）</div>
      </div>
    </div>
  );
}


