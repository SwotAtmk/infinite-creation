// lib/director/moves.js
// 运镜引擎：34 种运镜预设 + moveChannels 计算
import { MOVE_PRESETS, moveChannels } from './constants.js';

// 解析运镜：预计算起止状态
export function resolveMoves(moves, cameras, objects, duration) {
  const result = [];
  for (const move of moves) {
    const cam = cameras.find(c => c.id === move.camera_id);
    if (!cam) continue;
    const channels = moveChannels(move.kind, cam.orientation_mode);
    const resolved = { ...move, _channels: channels };
    // 预计算起止状态
    if (channels.position) {
      resolved._start_position = [...(cam.position || [0, 2, 5])];
      resolved._end_position = computeMoveEndPosition(move, cam, objects);
    }
    if (channels.rotation || channels.camera_target) {
      resolved._start_rotation = cam.rotation ? [...cam.rotation] : [0, 0, 0, 1];
      resolved._end_rotation = computeMoveEndRotation(move, cam, objects);
    }
    if (channels.focal_length_mm) {
      resolved._start_focal = cam.focal_length_mm || 50;
      resolved._end_focal = computeMoveEndFocal(move, cam);
    }
    if (channels.focus_distance_m) {
      resolved._start_focus = cam.focus_distance_m || 5;
      resolved._end_focus = computeMoveEndFocus(move, cam, objects);
    }
    if (channels.aperture_fstop) {
      resolved._start_aperture = cam.aperture_fstop || 0;
      resolved._end_aperture = computeMoveEndAperture(move, cam);
    }
    result.push(resolved);
  }
  return result;
}

function computeMoveEndPosition(move, cam, objects) {
  const base = [...(cam.position || [0, 2, 5])];
  const distance = 2;
  switch (move.kind) {
    case 'dolly_in': case 'zoom_in': case 'crash_zoom':
      return [base[0], base[1], base[2] - distance];
    case 'dolly_out': case 'zoom_out':
      return [base[0], base[1], base[2] + distance];
    case 'truck_l': return [base[0] - distance, base[1], base[2]];
    case 'truck_r': return [base[0] + distance, base[1], base[2]];
    case 'crane_up': return [base[0], base[1] + distance, base[2]];
    case 'crane_down': return [base[0], base[1] - distance, base[2]];
    case 'rise_out': return [base[0], base[1] + distance * 2, base[2]];
    case 'aerial': return [base[0] + distance, base[1] + distance, base[2] + distance];
    case 'fly_through': return [base[0] * 2, base[1] + 1, base[2] * 2];
    case 'foreground_pass': {
      const subj = objects.find(o => o.id === move.target_id);
      return subj ? [subj.position[0] + 1, subj.position[1] + 0.5, subj.position[2] + 1] : base;
    }
    case 'follow': case 'lead': case 'side_follow': case 'follow_pan': {
      const subj = objects.find(o => o.id === move.target_id);
      if (subj) return [subj.position[0] + 3, subj.position[1] + 1.5, subj.position[2] + 3];
      return base;
    }
    case 'orbit': case 'orbit_half': case 'orbit_full': case 'spiral_up': case 'spiral_down': {
      const subj = objects.find(o => o.id === move.target_id);
      if (subj) {
        const r = 3;
        return [subj.position[0] + r, subj.position[1] + 1.5, subj.position[2] + r];
      }
      return base;
    }
    default: return base;
  }
}

function computeMoveEndRotation(move, cam, objects) {
  return cam.rotation || [0, 0, 0, 1];
}

function computeMoveEndFocal(move, cam) {
  switch (move.kind) {
    case 'zoom_in': case 'crash_zoom': return Math.min(120, (cam.focal_length_mm || 50) + 30);
    case 'zoom_out': return Math.max(18, (cam.focal_length_mm || 50) - 30);
    default: return cam.focal_length_mm || 50;
  }
}

function computeMoveEndFocus(move, cam, objects) {
  if (move.kind === 'rack_focus') {
    const subj = objects.find(o => o.id === move.target_id);
    if (subj) return Math.hypot(subj.position[0] - (cam.position || [0,0,5])[0], subj.position[2] - (cam.position || [0,0,5])[2]);
  }
  return cam.focus_distance_m || 5;
}

function computeMoveEndAperture(move, cam) {
  if (move.kind === 'rack_focus') return 2.8;
  return cam.aperture_fstop || 0;
}

export function getMovePresets() { return MOVE_PRESETS; }
