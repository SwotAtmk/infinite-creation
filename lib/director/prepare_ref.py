#!/usr/bin/env python3
"""把场景参考图（普通透视图）裁成 SHARP 需要的透视输入并写 EXIF 焦距。

用法: python prepare_ref.py <ref.png> <out.png>
- 中心裁成 1024×704（比例 1.45，接近参考图常见构图，避免拉伸变形）；
- 写 EXIF FocalLengthIn35mmFilm=21（SHARP 从 EXIF 读焦距，无 EXIF 默认 30mm 会几何失真）。
"""
import sys
import numpy as np
import piexif
from PIL import Image

ref_path, out_path = sys.argv[1], sys.argv[2]
ow, oh = 1024, 704
im = Image.open(ref_path).convert('RGB')
w, h = im.size
# 中心裁切到目标宽高比，再缩放到 1024×704（保持透视比例，不拉伸）
target = ow / oh
if w / h > target:
    nw = round(h * target)
    left = (w - nw) // 2
    im = im.crop((left, 0, left + nw, h))
else:
    nh = round(w / target)
    top = (h - nh) // 2
    im = im.crop((0, top, w, top + nh))
im = im.resize((ow, oh), Image.Resampling.LANCZOS)
exif = {'0th': {}, 'Exif': {piexif.ExifIFD.FocalLengthIn35mmFilm: 21}, 'GPS': {}, '1st': {}, 'thumbnail': None}
im.save(out_path, exif=piexif.dump(exif))
print(f'prepared {ref_path} -> {out_path} ({ow}x{oh})')
