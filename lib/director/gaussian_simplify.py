#!/usr/bin/env python3
"""精简 SHARP 生成的 3DGS PLY：剔除半透明雾点/大模糊片，再做体素抽稀。

保留主体表面与立体视差，把上百万高斯点压到数万个「干净的大块面」，
避免密集碎点造成的杂乱感；输出仍是标准 binary_little_endian 3DGS PLY，
尾部 SHARP 附加的 extrinsic/intrinsic 等 element 原样保留。

用法：python gaussian_simplify.py <in.ply> <out.ply> [--target 80000]
"""
import argparse
import os
import sys
import numpy as np

FIELDS = [
    'x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
    'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
]
DTYPE = np.dtype([(f, '<f4') for f in FIELDS])
VERTEX_BYTES = DTYPE.itemsize  # 56 bytes / vertex（14 float）


def read_header(f):
    header = bytearray()
    while True:
        line = f.readline()
        if not line:
            raise ValueError('PLY 头不完整')
        header += line
        if line.strip() == b'end_header':
            break
    text = header.decode('latin1')
    if 'format binary_little_endian 1.0' not in text:
        raise ValueError('仅支持 binary_little_endian 1.0')
    lines = text.splitlines()
    import re
    m = re.search(r'element vertex (\d+)', text)
    if not m:
        raise ValueError('缺少 element vertex')
    # 只取 element vertex 段内的属性（后续还有 extrinsic/intrinsic 等附加 element）
    start = next(i for i, l in enumerate(lines) if l.startswith('element vertex '))
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith('element ')), len(lines))
    props = [l.split()[2] for l in lines[start + 1:end] if l.startswith('property float ')]
    if props != FIELDS:
        raise ValueError(f'高斯属性不匹配: {props}')
    return bytes(header), int(m.group(1)), text


def voxel_pick(xyz, alpha, voxel):
    """按体素分组，保留每组 alpha 最高的点（最实心、最清晰）。"""
    mins = xyz.min(axis=0)
    key = np.floor((xyz - mins) / voxel).astype('i8')
    code = key[:, 0] * 10_000_000 + key[:, 1] * 10_000 + key[:, 2]
    order = np.lexsort((-alpha, code))
    c = code[order]
    first = np.empty(len(c), dtype=bool)
    first[0] = True
    first[1:] = c[1:] != c[:-1]
    return order[first]


def simplify(in_path, out_path, target=160000, min_alpha=0.40, max_scale=0.06, scale_boost=1.6):
    with open(in_path, 'rb') as f:
        header, n, text = read_header(f)
        data = np.frombuffer(f.read(n * VERTEX_BYTES), dtype=DTYPE, count=n)
        tail = f.read()

    if len(data) != n:
        raise ValueError(f'顶点数据截断: 期望 {n}, 实际 {len(data)}')

    # 1) 剔除半透明雾点（低 opacity）与巨大的模糊散片（scale 异常大）
    alpha = 1.0 / (1.0 + np.exp(-data['opacity'].astype('f8')))
    smax = np.exp(np.maximum.reduce([
        data['scale_0'].astype('f8'), data['scale_1'].astype('f8'), data['scale_2'].astype('f8'),
    ]))
    keep = (alpha >= min_alpha) & (smax <= max_scale)
    data = data[keep]
    alpha = alpha[keep]
    if len(data) == 0:
        raise ValueError('过滤后无剩余高斯点')

    # 2) 体素抽稀：二分搜索体素尺寸，让保留点数逼近 target（点数随体素增大单调减少）
    xyz = np.stack([data['x'], data['y'], data['z']], axis=1).astype('f8')
    lo, hi = 0.005, 0.20
    best_idx = None
    for _ in range(12):
        mid = (lo + hi) / 2
        idx = voxel_pick(xyz, alpha, mid)
        if best_idx is None or abs(len(idx) - target) < abs(len(best_idx) - target):
            best_idx = idx
        if len(idx) > target:
            lo = mid
        else:
            hi = mid
    out = data[best_idx].copy()
    # 点数变少后适度放大留存高斯片，让相邻片重新搭接成连续的大块面（而不是稀疏点阵）
    if scale_boost != 1.0:
        boost = np.log(scale_boost)
        out['scale_0'] += boost
        out['scale_1'] += boost
        out['scale_2'] += boost

    new_header = text.replace(f'element vertex {n}', f'element vertex {len(out)}', 1).encode('latin1')
    tmp = out_path + '.tmp'
    with open(tmp, 'wb') as f:
        f.write(new_header)
        f.write(out.tobytes())
        f.write(tail)
    os.replace(tmp, out_path)
    return n, len(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('in_ply')
    ap.add_argument('out_ply')
    ap.add_argument('--target', type=int, default=160000)
    ap.add_argument('--min-alpha', type=float, default=0.40)
    ap.add_argument('--max-scale', type=float, default=0.06)
    ap.add_argument('--scale-boost', type=float, default=1.6)
    args = ap.parse_args()
    n, m = simplify(args.in_ply, args.out_ply, args.target, args.min_alpha, args.max_scale, args.scale_boost)
    print(f'simplified {n} -> {m} ({100.0 * m / n:.1f}%)', flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(f'ERROR: {e}', file=sys.stderr, flush=True)
        sys.exit(1)
