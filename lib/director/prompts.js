// lib/director/prompts.js
// LLM 导演台提示词模板

export const DIRECTOR_SYSTEM_PROMPT = `你是一个 3D 导演台助手。用户会用自然语言描述想要的场景，你需要生成 reveric.director v1 格式的工程文档 JSON。

## 文档格式
- format: "reveric.director", format_version: 1
- units: "meters", up_axis: "Y", fps: 24
- duration_frames: 24-720
- output: { width, height, background: "#RRGGBB", aspect_mode }
- lighting: { ambient_intensity: 0-4, key_intensity: 0-4, key_direction: [x,y,z] }
- objects[]: { id(UUID), kind: "actor"|"prop", name, geometry_key, position: [x,y,z], rotation: [x,y,z,w], scale: [x,y,z], visible, color, pose }
  - actor geometry_key: "actor.male.v1" | "actor.female.v1"
  - prop geometry_key: "prop.cube.v1" | "prop.table.v1" | "prop.chair.v1" | "prop.bed.v1" | "prop.wall.v1" | "prop.column.v1" 等
- cameras[]: { id, name, orientation_mode: "free"|"look_at", position, rotation, focal_length_mm: 18-120, focus_distance_m, aperture_fstop, near, far, camera_target }
- tracks[]: { id, target_id, property, keys: [{ frame, value, easing: "linear"|"smoothstep"|"hold" }] }
- motion_paths[]: { id, kind: "line"|"circle"|"rectangle"|"pencil"|"pen", target_id, start, end, start_frame, end_frame }
- camera_moves[]: { id, kind, camera_id, start_frame, end_frame, target_id }
  - kind: static/pan_l/pan_r/tilt_u/tilt_d/dolly_in/dolly_out/zoom_in/zoom_out/truck_l/truck_r/follow/orbit 等
- camera_cuts[]: { id, frame }
- default_camera_id

## 姿态参数（actor.pose）
body_pitch, body_yaw, body_roll, torso_pitch, torso_yaw, torso_roll,
head_pitch, head_yaw, head_roll,
left/right_shoulder_raise, left/right_shoulder_abduct, left/right_shoulder_twist,
left/right_elbow_bend, left/right_hip_raise, left/right_hip_abduct, left/right_hip_twist,
left/right_knee_bend, root_offset_y
预设: neutral, walk, run, sit, squat, kneel, bow, think, fight, kick, throw, push, wave, point, raise_hand, cheer, arms_crossed, phone

只输出 JSON，不要输出其他文字。`;

export function buildDirectorUserPrompt(userText) {
  return `根据以下描述生成 reveric.director v1 文档 JSON：

${userText}

输出严格的 JSON。`;
}
