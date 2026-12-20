// lib/director/schema.js
// reveric.director v1 文档校验与归一化（镜像 schema.dart validateDocument）
import {
  REQUIRED_FIELDS, MAX_BYTES, MAX_TRACKS, MAX_PATHS, MAX_MOVES, MAX_UNITS,
  MAX_PROPS, MAX_CAMERAS, MIN_FRAMES, MAX_FRAMES, FRAME_RATE,
  ACTOR_GEOMETRIES, PROP_GEOMETRIES, POSE_IDS, MOVE_KINDS, CAMERA_PRESETS,
  PROPERTY_KINDS, DIRECTOR_PROPERTIES, POSE_PARAMETERS,
  OBJECT_POSITION_LIMIT, CAMERA_POSITION_LIMIT,
} from './constants.js';

const FORMAT = 'reveric.director';
const FORMAT_VERSION = 1;

export class DirectorSchemaError extends Error {
  constructor(code, message) { super(`${code}: ${message}`); this.code = code; }
}

// ── 工具函数 ──
function isMap(v) { return v && typeof v === 'object' && !Array.isArray(v); }
function isUuid(v) { return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v); }
function isColor(v) { return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v); }
function isUnit(v) { return typeof v === 'number' && Number.isFinite(v); }
function isVec3(v) { return Array.isArray(v) && v.length === 3 && v.every(isUnit); }
function isQuat(v) { return Array.isArray(v) && v.length === 4 && v.every(isUnit); }
function isEuler(v) { return Array.isArray(v) && v.length === 3 && v.every(isUnit); }
function isColorVec(v) { return Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && n >= 0 && n <= 1); }
function isNonEmptyString(v) { return typeof v === 'string' && v.trim().length > 0; }

function error(code, message) { throw new DirectorSchemaError(code, message); }

// ── 校验入口 ──
export function validateDocument(input) {
  if (!isMap(input)) error('invalid_document', 'document must be a JSON object');
  const missing = REQUIRED_FIELDS.split(' ').filter(k => !Object.prototype.hasOwnProperty.call(input, k));
  if (missing.length) error('required_fields', `missing required fields: ${missing.join(', ')}`);
  if (input.format !== FORMAT) error('format', `format must be "${FORMAT}", got ${JSON.stringify(input.format)}`);
  if (input.format_version !== FORMAT_VERSION) error('format_version', `format_version must be ${FORMAT_VERSION}`);
  if (!isUuid(input.id)) error('invalid_id', 'invalid id (UUID v4 expected)');
  if (!Number.isInteger(input.revision) || input.revision < 1) error('invalid_revision', 'revision must be a positive integer');
  if (!isNonEmptyString(input.title)) error('invalid_title', 'title must be a non-empty string');
  if (input.units !== 'meters') error('invalid_units', 'units must be "meters"');
  if (input.up_axis !== 'Y') error('invalid_up_axis', 'up_axis must be "Y"');
  if (input.fps !== FRAME_RATE) error('invalid_fps', `fps must be ${FRAME_RATE}`);
  if (!Number.isInteger(input.duration_frames) || input.duration_frames < MIN_FRAMES || input.duration_frames > MAX_FRAMES)
    error('invalid_duration', `duration_frames must be an integer in [${MIN_FRAMES}, ${MAX_FRAMES}]`);
  validateOutput(input.output);
  validateLighting(input.lighting);
  validateObjects(input.objects);
  validateCameras(input.cameras, input.objects);
  validateTracks(input.tracks, input.objects, input.cameras, input.duration_frames);
  validateMotionPaths(input.motion_paths, input.objects, input.cameras, input.duration_frames);
  validateCameraMoves(input.camera_moves, input.cameras, input.objects, input.duration_frames);
  validateCameraCuts(input.camera_cuts, input.duration_frames);
  validateDefaultCamera(input.default_camera_id, input.cameras);
  if (JSON.stringify(input).length > MAX_BYTES) error('too_large', `document exceeds ${MAX_BYTES / 1024} KB`);
  return input;
}

function validateOutput(output) {
  if (!isMap(output)) error('invalid_output', 'output must be an object');
  if (!Number.isInteger(output.width) || output.width < 1) error('invalid_output_width', 'output.width must be a positive integer');
  if (!Number.isInteger(output.height) || output.height < 1) error('invalid_output_height', 'output.height must be a positive integer');
  if (!isColor(output.background)) error('invalid_background', 'output.background must be "#RRGGBB"');
  if (!['auto', '16:9', '4:3', '1:1', '9:16'].includes(output.aspect_mode)) error('invalid_aspect_mode', 'output.aspect_mode invalid');
}

function validateLighting(lighting) {
  if (!isMap(lighting)) error('invalid_lighting', 'lighting must be an object');
  if (!isUnit(lighting.ambient_intensity) || lighting.ambient_intensity < 0 || lighting.ambient_intensity > 4) error('invalid_ambient', 'ambient_intensity must be in [0, 4]');
  if (!isUnit(lighting.key_intensity) || lighting.key_intensity < 0 || lighting.key_intensity > 4) error('invalid_key_intensity', 'key_intensity must be in [0, 4]');
  if (!isVec3(lighting.key_direction)) error('invalid_key_direction', 'key_direction must be a 3-number array');
}

function validateObjects(objects) {
  if (!Array.isArray(objects)) error('invalid_objects', 'objects must be an array');
  if (objects.length > MAX_UNITS) error('too_many_objects', `at most ${MAX_UNITS} objects`);
  const ids = new Set();
  let propCount = 0;
  const mountsToValidate = [];
  for (const obj of objects) {
    if (!isMap(obj)) error('invalid_object', 'each object must be an object');
    if (!isUuid(obj.id)) error('invalid_object_id', 'invalid object id');
    if (ids.has(obj.id)) error('duplicate_object_id', `duplicate object id ${obj.id}`);
    ids.add(obj.id);
    if (!['actor', 'prop'].includes(obj.kind)) error('invalid_object_kind', `kind must be actor|prop, got ${obj.kind}`);
    if (!isNonEmptyString(obj.name)) error('invalid_object_name', 'name must be non-empty');
    if (obj.kind === 'actor') {
      if (!ACTOR_GEOMETRIES.includes(obj.geometry_key)) error('invalid_actor_geometry', `actor geometry_key must be one of ${ACTOR_GEOMETRIES.join(', ')}`);
    } else {
      // prop.scene.* 是外部建模（sculta）产物：geometry_key 动态生成，只校验格式
      const isSceneModel = typeof obj.geometry_key === 'string' && /^prop\.scene\.[a-z0-9-]+\.v1$/.test(obj.geometry_key);
      if (!PROP_GEOMETRIES.includes(obj.geometry_key) && !isSceneModel) error('invalid_prop_geometry', `prop geometry_key invalid`);
      propCount++;
    }
    if (propCount > MAX_PROPS) error('too_many_props', `at most ${MAX_PROPS} props`);
    if (!isVec3(obj.position)) error('invalid_position', 'position must be a 3-number array');
    if (obj.position.some(c => Math.abs(c) > OBJECT_POSITION_LIMIT)) error('position_out_of_range', `position components must be within ±${OBJECT_POSITION_LIMIT}`);
    if (!isQuat(obj.rotation)) error('invalid_rotation', 'rotation must be a quaternion [x,y,z,w]');
    if (!isVec3(obj.scale)) error('invalid_scale', 'scale must be a 3-number array');
    if (obj.kind === 'actor' && !obj.scale.every(s => Math.abs(s - obj.scale[0]) < 1e-4)) error('non_uniform_actor_scale', 'actor scale must be uniform');
    if (obj.scale.some(s => s < 0.1 || s > 10)) error('scale_out_of_range', 'scale components must be in [0.1, 10]');
    if (typeof obj.visible !== 'boolean') error('invalid_visible', 'visible must be boolean');
    if (obj.kind === 'actor') validatePose(obj.pose);
    // 外部建模产物（sculta 场景 GLB）：model_url 指向项目内相对路径，经 /files/<rel> 托管
    if (obj.model_url != null && typeof obj.model_url !== 'string') error('invalid_model_url', 'model_url must be a string');
    // 挂载（手持/背负）：记录待校验（actor_id 可能指向后定义的 actor，循环后统一校验）
    if (obj.kind === 'prop' && obj.mount != null) mountsToValidate.push(obj);
  }
  for (const obj of mountsToValidate) {
    const m = obj.mount;
    if (!isMap(m)) error('invalid_mount', 'mount must be an object');
    if (!ids.has(m.actor_id)) error('unknown_mount_target', `mount actor_id ${m.actor_id} not found`);
    if (!['hand_r', 'hand_l', 'back', 'spine', 'head'].includes(m.socket)) error('invalid_mount_socket', `mount socket must be hand_r|hand_l|back|spine|head, got ${m.socket}`);
  }
}

function validatePose(pose) {
  if (!isMap(pose)) return;
  for (const [k, v] of Object.entries(pose)) {
    if (!POSE_IDS.includes(k)) error('invalid_pose_parameter', `unknown pose parameter ${k}`);
    if (typeof v !== 'number' || !Number.isFinite(v)) error('invalid_pose_value', `${k} must be a number`);
  }
}

function validateCameras(cameras, objects) {
  if (!Array.isArray(cameras)) error('invalid_cameras', 'cameras must be an array');
  if (cameras.length > MAX_CAMERAS) error('too_many_cameras', `at most ${MAX_CAMERAS} cameras`);
  const ids = new Set();
  const objIds = new Set(objects.map(o => o.id));
  for (const cam of cameras) {
    if (!isUuid(cam.id)) error('invalid_camera_id', 'invalid camera id');
    if (ids.has(cam.id)) error('duplicate_camera_id', `duplicate camera id ${cam.id}`);
    ids.add(cam.id);
    if (!['free', 'look_at'].includes(cam.orientation_mode)) error('invalid_orientation_mode', `orientation_mode must be free|look_at`);
    if (cam.orientation_mode === 'free') {
      if (!isQuat(cam.rotation)) error('invalid_camera_rotation', 'free camera needs rotation quaternion');
    } else {
      if (!isMap(cam.camera_target)) error('invalid_camera_target', 'look_at camera needs camera_target object');
      const t = cam.camera_target;
      if (!['point', 'object', 'bone'].includes(t.mode)) error('invalid_target_mode', `camera_target.mode must be point|object|bone`);
      if (t.mode === 'point' && !isVec3(t.point)) error('invalid_target_point', 'point target needs point [x,y,z]');
      if ((t.mode === 'object' || t.mode === 'bone') && !objIds.has(t.target_id)) error('unknown_target_id', `camera_target.target_id not found in objects`);
      if (t.mode === 'bone' && !isNonEmptyString(t.bone)) error('invalid_target_bone', 'bone target needs bone name');
    }
    if (!isUnit(cam.focal_length_mm) || cam.focal_length_mm < 18 || cam.focal_length_mm > 120) error('invalid_focal', 'focal_length_mm must be in [18, 120]');
    if (!isUnit(cam.focus_distance_m) || cam.focus_distance_m < 0.2 || cam.focus_distance_m > 200) error('invalid_focus', 'focus_distance_m must be in [0.2, 200]');
    if (!isUnit(cam.aperture_fstop) || cam.aperture_fstop < 0 || cam.aperture_fstop > 32) error('invalid_aperture', 'aperture_fstop must be in [0, 32]');
    if (!isUnit(cam.sensor_height_mm) || cam.sensor_height_mm < 1 || cam.sensor_height_mm > 100) error('invalid_sensor_height', 'sensor_height_mm must be in [1, 100]');
    if (!isUnit(cam.near) || !isUnit(cam.far) || cam.near >= cam.far) error('invalid_near_far', 'near must be < far');
    if (cam.position && cam.position.some(c => Math.abs(c) > CAMERA_POSITION_LIMIT)) error('camera_position_out_of_range', `camera position must be within ±${CAMERA_POSITION_LIMIT}`);
  }
}

function validateTracks(tracks, objects, cameras, duration) {
  if (!Array.isArray(tracks)) return;
  if (tracks.length > MAX_TRACKS) error('too_many_tracks', `at most ${MAX_TRACKS} tracks`);
  const objIds = new Set(objects.map(o => o.id));
  const camIds = new Set(cameras.map(c => c.id));
  const seen = new Set();
  for (const tr of tracks) {
    if (!isUuid(tr.id)) error('invalid_track_id', 'invalid track id');
    if (seen.has(`${tr.target_id}:${tr.property}`)) error('duplicate_track', `duplicate track for ${tr.target_id}.${tr.property}`);
    seen.add(`${tr.target_id}:${tr.property}`);
    if (!objIds.has(tr.target_id) && !camIds.has(tr.target_id)) error('unknown_track_target', `track target ${tr.target_id} not found`);
    if (!DIRECTOR_PROPERTIES[tr.property]) error('unknown_property', `unknown property ${tr.property}`);
    if (!Array.isArray(tr.keys) || tr.keys.length === 0) error('invalid_keys', 'track needs at least one keyframe');
    const frames = new Set();
    for (const k of tr.keys) {
      if (!Number.isInteger(k.frame) || k.frame < 0 || k.frame > duration) error('invalid_key_frame', `key frame ${k.frame} out of [0, ${duration}]`);
      if (frames.has(k.frame)) error('duplicate_key_frame', `duplicate frame ${k.frame}`);
      frames.add(k.frame);
      if (tr.property === 'visible' && k.easing !== 'hold') error('visible_requires_hold', 'visible track keys must use hold easing');
      if (!['linear', 'smoothstep', 'hold'].includes(k.easing)) error('invalid_easing', `easing must be linear|smoothstep|hold`);
      if (k.easing === 'hold' && !Object.prototype.hasOwnProperty.call(k, 'value')) error('hold_missing_value', 'hold keyframe needs value');
    }
  }
}

function validateMotionPaths(paths, objects, cameras, duration) {
  if (!Array.isArray(paths)) return;
  if (paths.length > MAX_PATHS) error('too_many_paths', `at most ${MAX_PATHS} motion paths`);
  const objIds = new Set(objects.map(o => o.id));
  // 相机也可作为寻路目标：镜头沿 waypoints 飞行（俯瞰→环绕→近景）
  const camIds = new Set((cameras || []).map(c => c.id));
  for (const p of paths) {
    if (!isUuid(p.id)) error('invalid_path_id', 'invalid path id');
    if (!['line', 'circle', 'rectangle', 'pencil', 'pen', 'waypoints'].includes(p.kind)) error('invalid_path_kind', `kind must be line|circle|rectangle|pencil|pen|waypoints`);
    if (!objIds.has(p.target_id) && !camIds.has(p.target_id)) error('unknown_path_target', `path target ${p.target_id} not found`);
    if (!Number.isInteger(p.start_frame) || !Number.isInteger(p.end_frame) || p.start_frame < 0 || p.end_frame > duration || p.start_frame > p.end_frame)
      error('invalid_path_frames', `start_frame/end_frame invalid`);
    if (p.motion != null && !['linear', 'ease_in', 'ease_out', 'ease_in_out'].includes(p.motion))
      error('invalid_path_motion', `motion must be linear|ease_in|ease_out|ease_in_out`);
    if (p.kind === 'waypoints') {
      // 寻路：场景点选的路径点序列，至少 2 个
      if (!Array.isArray(p.points) || p.points.length < 2 || !p.points.every(isVec3))
        error('invalid_path_waypoints', 'waypoints needs points[] (>=2 vec3)');
    } else if (!isVec3(p.start) || !isVec3(p.end)) {
      error('invalid_path_geometry', 'start and end must be vec3');
    }
  }
}

function validateCameraMoves(moves, cameras, objects, duration) {
  if (!Array.isArray(moves)) return;
  if (moves.length > MAX_MOVES) error('too_many_moves', `at most ${MAX_MOVES} camera moves`);
  const camIds = new Set(cameras.map(c => c.id));
  const objIds = new Set(objects.map(o => o.id));
  const intervals = new Map();
  for (const m of moves) {
    if (!isUuid(m.id)) error('invalid_move_id', 'invalid move id');
    if (!MOVE_KINDS.includes(m.kind)) error('invalid_move_kind', `kind must be one of ${MOVE_KINDS.join(', ')}`);
    if (!camIds.has(m.camera_id)) error('unknown_move_camera', `camera ${m.camera_id} not found`);
    if (!Number.isInteger(m.start_frame) || !Number.isInteger(m.end_frame) || m.start_frame < 0 || m.end_frame > duration || m.start_frame >= m.end_frame)
      error('invalid_move_frames', `start_frame/end_frame invalid`);
    if (m.target_id && !objIds.has(m.target_id)) error('unknown_move_target', `move target ${m.target_id} not found`);
    if (m.kind === 'custom') {
      // points 可选：缺失时相机保持机位基准位置（播放时沿直线/不动），有则按曲线飞行
      if (m.points != null && (!Array.isArray(m.points) || m.points.length < 2 || !m.points.every(isVec3)))
        error('invalid_move_points', 'custom move points must be a vec3 array (>=2) when present');
      if (m.motion != null && !['linear', 'ease_in', 'ease_out', 'ease_in_out'].includes(m.motion))
        error('invalid_move_motion', `custom move motion must be linear|ease_in|ease_out|ease_in_out`);
    }
    const prev = intervals.get(m.camera_id);
    if (prev && m.start_frame < prev) error('overlapping_move', `camera ${m.camera_id} has overlapping moves`);
    intervals.set(m.camera_id, m.end_frame);
  }
}

function validateCameraCuts(cuts, duration) {
  if (!Array.isArray(cuts)) return;
  let prevFrame = 0, prevEnd = 0;
  for (const c of cuts) {
    if (!isUuid(c.id)) error('invalid_cut_id', 'invalid cut id');
    if (!Number.isInteger(c.frame) || c.frame < 1 || c.frame > duration) error('invalid_cut_frame', `cut frame out of [1, ${duration}]`);
    if (c.frame <= prevFrame) error('non_increasing_cut', 'cut frames must strictly increase');
    // 镜头段 [frame, end_frame)：end_frame 省略时隐式到下一条切镜/片尾，不约束后续
    if (prevEnd && c.frame < prevEnd) error('overlapping_cut', 'cut segments must not overlap');
    if (c.end_frame != null) {
      if (!Number.isInteger(c.end_frame) || c.end_frame <= c.frame || c.end_frame > duration)
        error('invalid_cut_end_frame', `cut end_frame must be in (${c.frame}, ${duration}]`);
    }
    prevFrame = c.frame;
    prevEnd = Number.isInteger(c.end_frame) ? c.end_frame : c.frame;
  }
}

function validateDefaultCamera(defaultId, cameras) {
  if (!defaultId) return;
  if (!cameras.some(c => c.id === defaultId)) error('unknown_default_camera', `default_camera_id ${defaultId} not found`);
}

// ── 默认文档 ──
export function defaultDocument() {
  return {
    format: FORMAT, format_version: FORMAT_VERSION,
    id: crypto.randomUUID(), revision: 1, title: '未命名工程',
    units: 'meters', up_axis: 'Y', fps: FRAME_RATE, duration_frames: 96,
    output: { width: 1920, height: 1080, background: '#F2F4F8', aspect_mode: 'auto' },
    lighting: { ambient_intensity: 0.85, key_intensity: 1.6, key_direction: [0.55, -0.85, 0.35] },
    objects: [], cameras: [], tracks: [], motion_paths: [], camera_moves: [], camera_cuts: [],
    default_camera_id: null,
  };
}
