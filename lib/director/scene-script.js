// lib/director/scene-script.js
// 场景建模脚本常量：无 Node 依赖，可被前端页面与后端路由安全 import。
// （sculta.js 依赖 fs/path/crypto + core/config，前端 import 会经 llm.js→utils.js 拉进 node:crypto，
//  webpack 对 node: 前缀报 UnhandledSchemeError——所以把纯常量单独拆出来。）

// 内置示例脚本：LLM 不可用时的兜底（一个简单房间）
export const FALLBACK_SCENE_SCRIPT = `units('m')
floor = box(6, 5, 0.1, at=(0, 0, 0))
wall_back = box(6, 2.8, 0.12, at=(0, 1.4, -2.5))
wall_left = box(0.12, 2.8, 5, at=(-3, 1.4, 0))
room = union([floor, wall_back, wall_left])`;