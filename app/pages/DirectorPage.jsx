'use client';
// 3D 导演台：three.js 视口 + 资产栏 + 属性面板 + 时间轴
import { useState, useRef, useEffect, useCallback } from 'react';
import { Button, Input, Select, Slider, Tabs, Tab, Chip, Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Textarea } from '@heroui/react';
import { api } from '../api-client.js';
import { useToast } from '../toast';
import {
  ACTOR_GEOMETRIES, PROP_GEOMETRIES, PROP_GROUPS, PROP_PRESETS,
  MOVE_PRESETS, MOVE_GROUPS, CAMERA_PRESETS, ACTOR_POSES, POSE_PRESET_IDS,
} from '../../lib/director/constants.js';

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

  const [doc, setDoc] = useState(null);
  const [projectId, setProjectId] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [selectedType, setSelectedType] = useState(null); // actor|prop|camera
  const [leftTab, setLeftTab] = useState('actors');
  const [currentFrame, setCurrentFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [assetModal, setAssetModal] = useState(null); // {type:'actor'|'prop', geometryKey}
  const [moveModal, setMoveModal] = useState(null); // {cameraId}
  const [showPaths, setShowPaths] = useState(false);
  const [loading, setLoading] = useState(true);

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
      const { defaultDocument } = await import('../../lib/director/schema.js');
      if (disposed) return;
      const d = defaultDocument();
      docRef.current = d;
      const scene = new DirectorScene(canvasRef.current, d);
      sceneRef.current = scene;
      actorMgrRef.current = new ActorManager(scene);
      propMgrRef.current = new PropManager(scene);
      camMgrRef.current = new CameraManager(scene, d);
      pathMgrRef.current = new PathManager(scene);
      timelineRef.current = new TimelineManager(d);
      scene.onFrameSelect = (f) => setCurrentFrame(f);
      setDoc(d);
      setLoading(false);
      // 加载已有工程
      try {
        const projects = await api.get('/api/director/projects?pageSize=1');
        if (projects.items?.length) {
          await loadProject(projects.items[0].id);
        }
      } catch {}
      // resize
      const onResize = () => {
        const c = canvasRef.current;
        if (c) scene.resize(c.clientWidth, c.clientHeight);
      };
      onResize();
      window.addEventListener('resize', onResize);
      return () => { window.removeEventListener('resize', onResize); };
    })();
    return () => { disposed = true; };
  }, []);

  // 加载工程
  async function loadProject(id) {
    try {
      const p = await api.get('/api/director/projects/' + id);
      const d = p.document;
      if (!d) { toast.error('工程文档为空'); return; }
      docRef.current = d;
      setDoc(d);
      // 重建场景对象
      const scene = sceneRef.current;
      if (!scene) return;
      scene.scene.clear();
      scene.objects3d.clear();
      scene._setupLights();
      scene._setupGround();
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
      setProjectId(id);
      toast.success('已加载工程: ' + d.title);
    } catch (e) { toast.error(e.message); }
  }

  // 新建工程
  async function newProject() {
    const p = await api.post('/api/director/projects', { name: '新导演台工程', type: 'director' });
    await loadProject(p.id);
  }

  // 保存工程
  async function saveProject() {
    if (!projectId) { await newProject(); return; }
    try {
      const d = docRef.current;
      const objects = [];
      for (const [id, actor] of actorMgrRef.current.actors) {
        objects.push({ id, kind: 'actor', name: actor.def.name, geometry_key: actor.def.geometry_key,
          position: [actor.model.position.x, actor.model.position.y, actor.model.position.z],
          rotation: [actor.model.quaternion.x, actor.model.quaternion.y, actor.model.quaternion.z, actor.model.quaternion.w],
          scale: [actor.model.scale.x, actor.model.scale.y, actor.model.scale.z],
          visible: actor.model.visible, color: actor.def.color || '#bdbdbd', pose: {} });
      }
      for (const [id, prop] of propMgrRef.current.props) {
        objects.push({ id, kind: 'prop', name: prop.def.name, geometry_key: prop.def.geometry_key,
          position: [prop.model.position.x, prop.model.position.y, prop.model.position.z],
          rotation: [prop.model.quaternion.x, prop.model.quaternion.y, prop.model.quaternion.z, prop.model.quaternion.w],
          scale: [prop.model.scale.x, prop.model.scale.y, prop.model.scale.z],
          visible: prop.model.visible, color: prop.def.color || '#bdbdbd' });
      }
      const cameras = [];
      for (const [id, cam] of camMgrRef.current.cameras) {
        cameras.push({ id, name: cam.name || id, orientation_mode: cam.orientation_mode,
          position: cam.position || [0, 2, 5], rotation: cam.rotation || [0,0,0,1],
          focal_length_mm: cam.focal_length_mm || 50, focus_distance_m: cam.focus_distance_m || 5,
          aperture_fstop: cam.aperture_fstop || 0, near: cam.near || 0.1, far: cam.far || 100,
          camera_target: cam.camera_target || { mode: 'point', point: [0,1,0] } });
      }
      const updated = { ...d, objects, cameras, title: d.title };
      await api.put('/api/director/projects/' + projectId, { document: updated });
      docRef.current = updated;
      setDoc(updated);
      toast.success('已保存');
    } catch (e) { toast.error(e.message); }
  }

  // 添加角色
  async function addActor(geometryKey) {
    const d = docRef.current;
    const id = crypto.randomUUID();
    const def = { id, kind: 'actor', name: '角色' + (d.objects.filter(o => o.kind === 'actor').length + 1),
      geometry_key: geometryKey, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
      visible: true, color: '#bdbdbd', pose: {} };
    d.objects.push(def);
    await actorMgrRef.current.add(def);
    setSelectedId(id); setSelectedType('actor');
    setAssetModal(null);
    toast.success('已添加角色');
  }

  // 添加道具
  async function addProp(geometryKey) {
    const d = docRef.current;
    const id = crypto.randomUUID();
    const def = { id, kind: 'prop', name: '道具' + (d.objects.filter(o => o.kind === 'prop').length + 1),
      geometry_key: geometryKey, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
      visible: true, color: '#bdbdbd' };
    d.objects.push(def);
    await propMgrRef.current.add(def);
    setSelectedId(id); setSelectedType('prop');
    setAssetModal(null);
    toast.success('已添加道具');
  }

  // 添加相机
  function addCamera() {
    const d = docRef.current;
    const id = crypto.randomUUID();
    const def = { id, name: '相机' + (d.cameras.length + 1), orientation_mode: 'look_at',
      position: [3, 2, 5], rotation: [0, 0, 0, 1], focal_length_mm: 50, focus_distance_m: 5,
      aperture_fstop: 0, near: 0.1, far: 100, camera_target: { mode: 'point', point: [0, 1, 0] } };
    d.cameras.push(def);
    camMgrRef.current.add(def);
    camMgrRef.current.setActive(id);
    setSelectedId(id); setSelectedType('camera');
    toast.success('已添加相机');
  }

  // 添加运镜
  function addMove(cameraId, kind, targetId) {
    const d = docRef.current;
    const move = { id: crypto.randomUUID(), kind, camera_id: cameraId,
      start_frame: currentFrame, end_frame: Math.min(currentFrame + 24, d.duration_frames), target_id: targetId || null };
    d.camera_moves.push(move);
    toast.success('已添加运镜: ' + kind);
  }

  // 播放控制
  function togglePlay() {
    if (playing) { sceneRef.current?.pause(); setPlaying(false); }
    else { sceneRef.current?.play(); setPlaying(true); }
  }

  // 时间轴拖动
  function onFrameChange(frame) {
    setCurrentFrame(frame);
    sceneRef.current?.setFrame(frame);
    if (timelineRef.current) {
      timelineRef.current.applyFrame(frame, actorMgrRef.current, propMgrRef.current, camMgrRef.current);
    }
    sceneRef.current?.render();
  }

  // 导出静帧
  async function exportFrame() {
    const { Exporter } = await import('../../lib/director/exporter.js');
    const exporter = new Exporter(sceneRef.current.renderer, sceneRef.current.scene, sceneRef.current.camera);
    const blob = await exporter.exportFrame(currentFrame);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `frame_${currentFrame}.png`; a.click();
    URL.revokeObjectURL(url);
    toast.success('已导出静帧');
  }

  // AI 识图导入
  async function recognizeImage(file) {
    const formData = new FormData();
    formData.append('image', file);
    try {
      const result = await api.upload('/api/director/recognize', formData);
      const d = result.document;
      if (d) {
        docRef.current = d;
        setDoc(d);
        toast.success('识图完成，已导入 ' + (d.objects?.length || 0) + ' 个对象');
      }
    } catch (e) { toast.error(e.message); }
  }

  // 选中对象
  function selectObject(id, type) {
    setSelectedId(id); setSelectedType(type);
    sceneRef.current?.select(id);
  }

  const loadingOverlay = loading
    ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1115] text-default-400">加载导演台...</div>
    : null;

  const selectedActor = selectedType === 'actor' ? actorMgrRef.current?.get(selectedId) : null;
  const selectedProp = selectedType === 'prop' ? propMgrRef.current?.get(selectedId) : null;
  const selectedCam = selectedType === 'camera' ? camMgrRef.current?.get(selectedId) : null;

  return (
    <div className="flex flex-col h-screen bg-[#0F1115] text-[#E5E7EB]">
      {/* 顶栏 */}
      <div className="flex items-center gap-3 px-4 py-2 bg-[#171A21] border-b border-[#2A2F3A] shrink-0">
        <span className="text-base font-semibold">3D 导演台</span>
        <Input defaultValue="未命名工程" onChange={e => { if (docRef.current) docRef.current.title = e.target.value; }}
          className="h-8 w-48 bg-[#1E222C] border-[#2A2F3A] text-sm" />
        <Button size="sm" variant="flat" onClick={newProject}>新建</Button>
        <Button size="sm" variant="flat" onClick={saveProject}>保存</Button>
        <div className="flex-1" />
        <label className="cursor-pointer">
          <Button size="sm" variant="flat" className="bg-[#22D3EE]/20 text-[#22D3EE]">AI 识图导入</Button>
          <input type="file" accept="image/*" className="hidden" onChange={e => { if (e.target.files[0]) recognizeImage(e.target.files[0]); }} />
        </label>
        <Button size="sm" variant="flat" onClick={exportFrame}>导出静帧</Button>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* 左侧资产栏 */}
        <div className="w-56 bg-[#171A21] border-r border-[#2A2F3A] flex flex-col shrink-0">
          <Tabs selectedKey={leftTab} onChange={(k) => setLeftTab(k)} size="sm" className="px-2 pt-2">
            <Tab key="actors" title="角色" />
            <Tab key="props" title="道具" />
            <Tab key="cameras" title="机位" />
            <Tab key="moves" title="运镜" />
          </Tabs>
          <div className="flex-1 overflow-y-auto p-2">
            {leftTab === 'actors' && (
              <div className="space-y-2">
                <Button size="sm" variant="flat" onClick={() => setAssetModal({ type: 'actor' })}>+ 添加角色</Button>
                {ACTOR_GEOMETRIES.map(g => (
                  <Chip key={g} variant="flat" size="sm" onClick={() => addActor(g)}>{g === 'actor.male.v1' ? '男角色' : '女角色'}</Chip>
                ))}
              </div>
            )}
            {leftTab === 'props' && (
              <div className="space-y-2">
                <Button size="sm" variant="flat" onClick={() => setAssetModal({ type: 'prop' })}>+ 添加道具</Button>
                {PROP_GROUPS.map(group => (
                  <div key={group}>
                    <div className="text-xs text-[#9CA3AF] mt-2 mb-1">{group}</div>
                    <div className="flex flex-wrap gap-1">
                      {PROP_PRESETS.filter(p => p.group === group).map(p => (
                        <Chip key={p.name} variant="flat" size="sm" onClick={() => addProp(`prop.${p.name}.v1`)}>{p.name}</Chip>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {leftTab === 'cameras' && (
              <div className="space-y-2">
                <Button size="sm" variant="flat" onClick={addCamera}>+ 添加相机</Button>
                {camMgrRef.current?.all().map(cam => (
                  <div key={cam.id} onClick={() => selectObject(cam.id, 'camera')}
                    className={`p-2 rounded-lg cursor-pointer text-sm ${selectedId === cam.id ? 'bg-[#22D3EE]/20' : 'hover:bg-[#1E222C]'}`}>
                    {cam.name || cam.id.slice(0, 8)}
                  </div>
                ))}
              </div>
            )}
            {leftTab === 'moves' && (
              <div className="space-y-2">
                <div className="text-xs text-[#9CA3AF]">选择相机后添加运镜</div>
                {camMgrRef.current?.all().map(cam => (
                  <div key={cam.id} className="text-sm p-2 rounded-lg bg-[#1E222C]">{cam.name || cam.id.slice(0, 8)}</div>
                ))}
                {selectedId && selectedType === 'camera' && (
                  <div className="space-y-1">
                    <div className="text-xs text-[#9CA3AF] mt-2">添加运镜到当前相机</div>
                    {MOVE_GROUPS.map(group => (
                      <div key={group}>
                        <div className="text-xs text-[#9CA3AF]">{group}</div>
                        {MOVE_PRESETS.filter(m => m.group === group).map(m => (
                          <Chip key={m.id} variant="flat" size="sm" onClick={() => addMove(selectedId, m.id)}>{m.id}</Chip>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 中央视口 */}
        <div className="flex-1 flex flex-col">
          <div className="flex-1 relative">
            <canvas ref={canvasRef} className="w-full h-full block" />
            <div className="absolute top-2 left-2 flex gap-2">
              <Button size="sm" variant="flat" color={showPaths ? 'primary' : 'default'} onClick={() => setShowPaths(!showPaths)}>路径</Button>
            </div>
          </div>

          {/* 底部时间轴 */}
          <div className="h-32 bg-[#171A21] border-t border-[#2A2F3A] p-2 shrink-0">
            <div className="flex items-center gap-2 mb-2">
              <Button size="sm" variant="flat" onClick={togglePlay}>{playing ? '暂停' : '播放'}</Button>
              <span className="text-sm text-[#9CA3AF]">帧 {currentFrame} / {doc?.duration_frames || 96}</span>
              <input type="range" min={0} max={doc?.duration_frames || 96} value={currentFrame}
                onChange={e => onFrameChange(parseInt(e.target.value))}
                className="flex-1 accent-[#22D3EE]" />
            </div>
            <div className="relative h-20 bg-[#0F1115] rounded-lg overflow-hidden">
              {/* 帧刻度 */}
              {Array.from({ length: (doc?.duration_frames || 96) + 1 }, (_, i) => i % 12 === 0 ? (
                <div key={i} className="absolute top-0 bottom-0 border-l border-[#2A2F3A] text-[10px] text-[#9CA3AF] pl-1">{i}</div>
              ) : null)}
              {/* 切镜标记 */}
              {(doc?.camera_cuts || []).map((cut, i) => (
                <div key={i} className="absolute top-0 bottom-0 w-0.5 bg-[#EF4444]" style={{ left: `${(cut.frame / (doc?.duration_frames || 96)) * 100}%` }} />
              ))}
              {/* 当前帧指示器 */}
              <div className="absolute top-0 bottom-0 w-2 bg-[#22D3EE] rounded-full"
                style={{ left: `calc(${(currentFrame / (doc?.duration_frames || 96)) * 100}% - 4px)` }} />
            </div>
          </div>
        </div>

        {/* 右侧属性面板 */}
        <div className="w-64 bg-[#171A21] border-l border-[#2A2F3A] p-3 overflow-y-auto shrink-0">
          {selectedType === 'actor' && selectedActor && (
            <ActorPanel actor={selectedActor} onChange={(prop, val) => {
              if (prop === 'position') actorMgrRef.current.setPosition(selectedId, val);
              if (prop === 'rotation') actorMgrRef.current.setRotation(selectedId, val);
              if (prop === 'scale') actorMgrRef.current.setScale(selectedId, val);
              if (prop === 'color') actorMgrRef.current.setColor(selectedId, val);
              if (prop === 'visible') actorMgrRef.current.setVisible(selectedId, val);
              if (prop === 'pose') actorMgrRef.current.applyPreset(selectedId, val);
            }} />
          )}
          {selectedType === 'prop' && selectedProp && (
            <PropPanel prop={selectedProp} onChange={(prop, val) => {
              if (prop === 'position') propMgrRef.current.setPosition(selectedId, val);
              if (prop === 'rotation') propMgrRef.current.setRotation(selectedId, val);
              if (prop === 'scale') propMgrRef.current.setScale(selectedId, val);
              if (prop === 'color') propMgrRef.current.setColor(selectedId, val);
              if (prop === 'visible') propMgrRef.current.setVisible(selectedId, val);
            }} />
          )}
          {selectedType === 'camera' && selectedCam && (
            <CameraPanel camera={selectedCam} onChange={(prop, val) => {
              if (val !== undefined) selectedCam[prop] = val;
              camMgrRef.current._apply(selectedCam, currentFrame);
              sceneRef.current?.render();
            }} />
          )}
          {!selectedId && <div className="text-sm text-[#9CA3AF]">点击场景中的对象查看属性</div>}
        </div>
      </div>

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
                    <div className="text-xs text-[#9CA3AF] mb-1">{group}</div>
                    <div className="flex flex-wrap gap-1">
                      {PROP_PRESETS.filter(p => p.group === group).map(p => (
                        <Chip key={p.name} variant="flat" onClick={() => addProp(`prop.${p.name}.v1`)}>{p.name}</Chip>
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
      {loadingOverlay}
    </div>
  );
}

// 角色属性面板
function ActorPanel({ actor, onChange }) {
  const [pose, setPose] = useState('neutral');
  return (
    <div className="space-y-3">
      <div className="text-sm font-semibold">{actor.def.name}</div>
      <Vec3Row label="位置" value={actor.model.position} onChange={v => onChange('position', v)} />
      <QuatRow label="旋转" value={actor.model.quaternion} onChange={v => onChange('rotation', v)} />
      <Vec3Row label="缩放" value={actor.model.scale} onChange={v => onChange('scale', v)} />
      <div>
        <div className="text-xs text-[#9CA3AF] mb-1">颜色</div>
        <Input type="color" defaultValue={actor.def.color || '#bdbdbd'}
          onChange={e => onChange('color', e.target.value)} className="h-8 w-12 p-0" />
      </div>
      <div>
        <div className="text-xs text-[#9CA3AF] mb-1">姿态预设</div>
        <Select selectedKey={pose} onChange={(k) => { setPose(k); onChange('pose', k); }} size="sm">
          {POSE_PRESET_IDS.map(p => <Select.Item key={p} id={p}>{p}</Select.Item>)}
        </Select>
      </div>
    </div>
  );
}

// 道具属性面板
function PropPanel({ prop, onChange }) {
  return (
    <div className="space-y-3">
      <div className="text-sm font-semibold">{prop.def.name}</div>
      <Vec3Row label="位置" value={prop.model.position} onChange={v => onChange('position', v)} />
      <QuatRow label="旋转" value={prop.model.quaternion} onChange={v => onChange('rotation', v)} />
      <Vec3Row label="缩放" value={prop.model.scale} onChange={v => onChange('scale', v)} />
      <div>
        <div className="text-xs text-[#9CA3AF] mb-1">颜色</div>
        <Input type="color" defaultValue={prop.def.color || '#bdbdbd'}
          onChange={e => onChange('color', e.target.value)} className="h-8 w-12 p-0" />
      </div>
    </div>
  );
}

// 相机属性面板
function CameraPanel({ camera, onChange }) {
  return (
    <div className="space-y-3">
      <div className="text-sm font-semibold">{camera.name || '相机'}</div>
      <Select selectedKey={camera.orientation_mode} onChange={(k) => { camera.orientation_mode = k; onChange('orientation_mode', k); }} size="sm">
        <Select.Item id="free">自由视角</Select.Item>
        <Select.Item id="look_at">注视模式</Select.Item>
      </Select>
      <Vec3Row label="位置" value={camera._three?.position || [0, 2, 5]} onChange={v => { camera.position = v; onChange('position', v); }} />
      <SliderRow label="焦距" min={18} max={120} value={camera.focal_length_mm || 50}
        onChange={v => { camera.focal_length_mm = v; onChange('focal_length_mm', v); }} />
      <SliderRow label="光圈" min={0} max={32} step={0.1} value={camera.aperture_fstop || 0}
        onChange={v => { camera.aperture_fstop = v; onChange('aperture_fstop', v); }} />
    </div>
  );
}

// 通用组件
function Vec3Row({ label, value, onChange }) {
  return (
    <div>
      <div className="text-xs text-[#9CA3AF] mb-1">{label}</div>
      <div className="flex gap-1">
        {[0, 1, 2].map(i => (
          <Input key={i} type="number" step="0.1" value={value[i]?.toFixed(2) || 0}
            onChange={e => { const v = [...value]; v[i] = parseFloat(e.target.value) || 0; onChange(v); }}
            className="h-8 w-16 bg-[#1E222C] border-[#2A2F3A] text-sm text-center" />
        ))}
      </div>
    </div>
  );
}

function QuatRow({ label, value, onChange }) {
  return (
    <div>
      <div className="text-xs text-[#9CA3AF] mb-1">{label}</div>
      <div className="flex gap-1">
        {[0, 1, 2, 3].map(i => (
          <Input key={i} type="number" step="0.1" value={value[i]?.toFixed(3) || 0}
            onChange={e => { const v = [...value]; v[i] = parseFloat(e.target.value) || 0; onChange(v); }}
            className="h-8 w-14 bg-[#1E222C] border-[#2A2F3A] text-sm text-center" />
        ))}
      </div>
    </div>
  );
}

function SliderRow({ label, min, max, step = 1, value, onChange }) {
  return (
    <div>
      <div className="flex justify-between text-xs text-[#9CA3AF] mb-1">
        <span>{label}</span><span>{value?.toFixed(1)}</span>
      </div>
      <Slider min={min} max={max} step={step} value={value} onChange={(v) => onChange(v)} />
    </div>
  );
}
