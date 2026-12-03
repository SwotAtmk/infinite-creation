#!/usr/bin/env python3
"""在分镜宫格图上叠加角色名字。

生图模型很难在同一张图里稳定写出多个不同的中文名（经常全写成同一个），
所以宫格图只画「白模 + 高饱和纯色额带」，本脚本按额带颜色定位人物，
再把角色名叠加到脸部。用法：
  python3 scripts/draw-grid-labels.py <image.png> <spec.json>
spec: {"rows":2,"cols":3,"cast":[{"label":"王单","hex":"#FF00FF"}, ...]}
"""
import colorsys
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFont

FONT_CANDIDATES = [
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
]


def hex_rgb(s):
    s = str(s or '').lstrip('#')
    if len(s) != 6:
        return None
    try:
        return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        return None


def load_font(size):
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                continue
    return ImageFont.load_default()


def hue_distance(a, b):
    d = abs(a - b)
    return min(d, 1.0 - d)


def main():
    if len(sys.argv) < 3:
        print('usage: draw-grid-labels.py <image> <spec.json>', file=sys.stderr)
        return 2
    image_path, spec_path = sys.argv[1], sys.argv[2]
    spec = json.load(open(spec_path, encoding='utf-8'))
    rows = max(1, int(spec.get('rows') or 1))
    cols = max(1, int(spec.get('cols') or 1))
    cast = [c for c in (spec.get('cast') or []) if c.get('label') and hex_rgb(c.get('hex'))]

    im = Image.open(image_path).convert('RGBA')
    w, h = im.size
    cell_w, cell_h = w / cols, h / rows
    px = im.load()
    draw = ImageDraw.Draw(im)
    font = load_font(max(16, int(cell_h * 0.095)))

    for idx in range(rows * cols):
        r, c = divmod(idx, cols)
        x0, y0 = int(c * cell_w), int(r * cell_h)
        x1, y1 = int((c + 1) * cell_w), int((r + 1) * cell_h)
        for item in cast:
            target = hex_rgb(item['hex'])
            tr, tg, tb = target
            th, ts, tv = colorsys.rgb_to_hsv(tr / 255, tg / 255, tb / 255)
            pts = []
            # 每 2 像素采样；按色相+饱和度识别，容忍渲染后的明暗/色偏。
            for y in range(y0 + 4, y1 - 4, 2):
                for x in range(x0 + 4, x1 - 4, 2):
                    pr, pg, pb, _ = px[x, y]
                    mx, mn = max(pr, pg, pb), min(pr, pg, pb)
                    if mx - mn < 55 or mx < 70:
                        continue
                    h, s, v = colorsys.rgb_to_hsv(pr / 255, pg / 255, pb / 255)
                    if s < 0.35 or v < 0.2:
                        continue
                    if hue_distance(h, th) > 0.075:
                        continue
                    pts.append((x, y))
            if len(pts) < 18:
                continue
            # 取中位位置，避免少量杂色把中心拉偏。
            xs = sorted(p[0] for p in pts)
            ys = sorted(p[1] for p in pts)
            cx = xs[len(xs) // 2]
            cy = ys[len(ys) // 2]
            label = str(item['label'])
            draw.text((cx, cy + cell_h * 0.095), label, font=font, anchor='mm',
                      fill=(15, 15, 15, 255), stroke_width=2, stroke_fill=(255, 255, 255, 255))
    im.convert('RGB').save(image_path, quality=95)
    print('labeled', image_path)
    return 0


if __name__ == '__main__':
    sys.exit(main())
