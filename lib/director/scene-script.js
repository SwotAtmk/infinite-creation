// lib/director/scene-script.js
// 场景建模脚本常量与纯函数：无 Node 依赖，可被前端页面与后端路由安全 import。
// （sculta.js 依赖 fs/path/crypto + core/config，前端 import 会经 llm.js→utils.js 拉进 node:crypto，
//  webpack 对 node: 前缀报 UnhandledSchemeError——所以把纯常量/纯函数单独拆出来。）

// 内置兜底脚本：LLM 不可用/脚本不合法/部件超量时的极简房间（地板 + 2 面墙）。
// 关键：Sculta-Pipe 是 Z 轴向上——box(sx, sy, sz) 的第三个尺寸 sz 才是高度；
// z0=0 让墙体底面正好落在地板顶面 z=0（不漂浮、不下沉），at 的 z 被 z0 覆盖。
// 导出 GLB 时 sculta 转 Y-up：x 不变、y=z（高度）、z=-y。
export const FALLBACK_SCENE_SCRIPT = `units('m')
floor = box(6, 5, 0.1, at=(0, 0, -0.05))
wall_back = box(6, 0.12, 2.8, at=(0, 2.44, 0), z0=0)
wall_left = box(0.12, 5, 2.8, at=(-2.94, 0, 0), z0=0)
scene = union([floor, wall_back, wall_left])`;

// 场景建模硬上限：LLM 输出原语数超过该值视为「没有最简化」（如建了门框/窗框/一堆家具/散落小物），
// 直接回退到极简兜底房间；提示词要求 ≤ 8 个，这里留少量余量。
export const MAX_SCENE_PRIMITIVES = 12;

// sculta 场景识图建模提示词（scene-model 与 import-shots 两条路由共用同一份，避免各写一份漂移）。
export const SCENE_MODEL_PROMPT = `你是一个 3D 场景建模师。用户给你一张场景参考图，你需要用 Sculta-Pipe 脚本把它建模成**极简的白模场景**（导演台用来摆白模人物）。

## Sculta-Pipe 语法要点（务必严格照抄写法）
- 第一行必须 units('m')（单位米，**Z 轴向上**：x 向右、y 向场景深处、z 向上）
- 原语：box(sx,sy,sz, at=(x,y,z), z0=Z) / cyl(r,h,segs=32, at=) / cone(r0,r1,h) / sphere(r) / torus(R,r) / pipe(ro,ri,h)
- **box(sx, sy, sz) 含义：sx=沿 X 的宽、sy=沿 Y 的深、sz=沿 Z 的高度——第三个尺寸 sz 才是高度！**
- 定位：at=(x,y,z) 是盒子中心；z0=Z 表示底面高度（Z 起点，和 at 同时写时 z0 覆盖 z）；rot=(rx,ry,rz) 旋转
- 多部件：每个部件单独一行赋值（如 floor = box(...)），最后一行用 scene = union([...]) 合并导出（最后一行赋值即导出，不要写 export() —— sculta 不支持 export 语句）
- 禁止使用 mat()/color()/smooth()/flat() 等材质或着色语句：导演台会把所有部件统一渲染成白模，材质无效且 mat() 单独作语句会导致「expected mesh」校验失败。只输出几何原语与 union/cut/add。
- 列表推导：[box(1,1,1, at=(i,0,0)) for i in range(3)]（极简场景一般用不到）

## 坐标铁律（墙面漂浮的半空是错误！）
- 地板顶面在 z=0：floor = box(W, D, 0.1, at=(0, 0, -0.05))
- 所有竖向构件（墙、柱、门框等）的**底面必须落在 z=0**：最稳写法是加 z0=0，例如
  wall_back = box(6, 0.12, 2.8, at=(0, 2.44, 0), z0=0)   → 位于后侧（y≈+D/2）的墙，高 2.8m、厚 0.12m、底面贴地
  wall_left = box(0.12, 5, 2.8, at=(-2.94, 0, 0), z0=0)  → 位于左侧（x≈-W/2）的墙，底面贴地
  若不用 z0=，则必须令 at.z = 高度/2（墙高 2.8 → at.z=1.4），绝不能把高度写到 y、把厚度写成 sz。
- 错误示例（会变成贴地薄片/整体沉到地下/漂浮）：wall = box(6, 2.8, 0.12, at=(0, 1.4, -2.5))
- 家具/物件同样不允许悬空：底面 z=0（落地）或紧贴支撑物顶面（如桌面），at.z = 支撑面高度 + 高度/2。

## 极简要求（核心：最简化就行！）
1. 只做「地板 + 最多 2 面墙 + 最多 3 个最显眼的主体物件」，**总原语数 ≤ 8 个（硬上限 10 个）**。
2. 只保留画面里最突出的 1-3 个主体（如一张桌子、一张床、一个柜台），每个主体用**一个 box 或 cyl** 近似即可（不要拆桌腿、抽屉、把手、靠背等细节）。
3. 不要建：门框、窗框、踢脚线、天花板、多余的墙（只建镜头看得到的 1-2 面墙）、装饰品、小摆件、多把椅子、成排柜子、楼梯栏杆、列表推导生成的一排重复物。
4. 房间尺寸 4-8m 见方，墙高 2.8m，家具按真实比例（桌高 0.75m、椅高 0.45m、床长 2m、高 0.5m），部件命名用英文小写（floor/wall_back/table/bed 等）。
5. 场景中心在原点 (0,0,0)。

## 输出格式（严格 JSON）
{
  "script": "<完整的 Sculta-Pipe 脚本，多行用 \\n 分隔>",
  "summary": "<一句话描述建模了什么>"
}

只输出 JSON，不要输出其他文字。`;

// ── LLM 脚本纠偏与精简统计（纯字符串处理，不改写 union 等结构） ──

const BOX_ASSIGN_RE = /^(\s*)([A-Za-z_]\w*)(\s*=\s*)box\((.+)\)\s*$/;
const WALL_NAME_RE = /(wall|partition|roof|ceiling|隔断|墙|天花|屋顶)/i;
const FLOOR_NAME_RE = /(floor|ground|地板|地面)/i;
const NUM = '(-?(?:\\d+\\.?\\d*|\\.\\d+))';
const AT_RE = new RegExp(`at\\s*=\\s*\\(\\s*${NUM}\\s*,\\s*${NUM}\\s*,\\s*${NUM}\\s*\\)`);
const Z0_RE = new RegExp(`z0\\s*=\\s*${NUM}`);
const DIMS_RE = new RegExp(`^\\s*${NUM}\\s*,\\s*${NUM}\\s*,\\s*${NUM}([\\s\\S]*)$`);

function fmtNum(n) {
  const r = Math.round(n * 1e6) / 1e6;
  return String(Object.is(r, -0) ? 0 : r);
}

// 修正 LLM 脚本里两类典型几何错误（都只在单行 `name = box(...)` 上做保守改写）：
// 1) 墙把高度写进 y、厚度写进 sz（如 box(6, 2.8, 0.12)）→ 交换 sy/sz 变回薄×高；
// 2) 墙面/竖向薄件底面没落到 z=0（漂浮或沉入地下）→ 用 z0=0 或 at.z=高度/2 贴地；
//    地板顶面没在 z=0 → 顶面对齐 z=0。
export function repairSceneScript(script) {
  if (!script) return script;
  let changed = false;
  const lines = String(script).split('\n').map((line) => {
    const m = BOX_ASSIGN_RE.exec(line);
    if (!m) return line;
    const [, indent, name, eq, args] = m;
    const d = DIMS_RE.exec(args);
    if (!d) return line;
    let a = Number(d[1]), b = Number(d[2]), c = Number(d[3]);
    if (![a, b, c].every(Number.isFinite)) return line;
    const rest0 = d[4] || '';
    const wallByName = WALL_NAME_RE.test(name);
    const floorByName = FLOOR_NAME_RE.test(name);
    let rest = rest0;
    let touched = false;

    // 1) 墙面尺寸轴写反：第三尺寸很小、y 却很大 → 交换成「厚度 × 高度」
    if (wallByName && c > 0 && c < 0.6 && b >= 1.2) {
      [b, c] = [c, b];
      touched = true;
    }

    // sculta：at 与 z0 同时出现时 z0 覆盖 z，所以优先按 z0 判断底面高度
    const z0M = Z0_RE.exec(rest);
    const atM = z0M ? null : AT_RE.exec(rest);
    if (atM || z0M) {
      let bottom, top;
      if (atM) {
        const zc = Number(atM[3]);
        bottom = zc - c / 2;
        top = zc + c / 2;
      } else {
        const z0 = Number(z0M[1]);
        bottom = z0;
        top = z0 + c;
      }
      const wallLike = !floorByName && (wallByName || (Math.min(a, b) <= 0.35 && c >= 1.2));
      if (floorByName) {
        // 地板：顶面贴 z=0（厚度 0.1 → 中心 -0.05 / z0=-0.1）
        if (Math.abs(top) > 0.05) {
          rest = atM
            ? rest.replace(AT_RE, `at=(${atM[1]}, ${atM[2]}, ${fmtNum(-c / 2)})`)
            : rest.replace(Z0_RE, `z0=${fmtNum(-c)}`);
          touched = true;
        }
      } else if (wallLike && Math.abs(bottom) > 0.05) {
        // 墙面等竖向薄件：底面落到地板顶面 z=0
        rest = atM
          ? rest.replace(AT_RE, `at=(${atM[1]}, ${atM[2]}, ${fmtNum(c / 2)})`)
          : rest.replace(Z0_RE, 'z0=0');
        touched = true;
      }
    }

    if (!touched) return line;
    changed = true;
    return `${indent}${name}${eq}box(${fmtNum(a)}, ${fmtNum(b)}, ${fmtNum(c)}${rest})`;
  });
  return changed ? lines.join('\n') : script;
}

// 统计脚本里的原语数量（去掉注释后按 `box(`/`cyl(` 等调用计数）
export function countScenePrimitives(script) {
  const s = String(script || '').replace(/#.*$/gm, '');
  const m = s.match(/\b(?:box|cyl|cone|sphere|torus|pipe|revolve|extrude2d)\s*\(/g);
  return m ? m.length : 0;
}
