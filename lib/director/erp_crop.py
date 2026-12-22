#!/usr/bin/env python3
"""从 2:1 等距柱状（ERP）全景图裁出正前方透视视角，供 SHARP 单图高斯重建。

用法: python erp_crop.py <erp.png> <out.png> [yaw_deg]
- 水平 FOV 80°、垂直 FOV 55°，输出 1024×704（与阶段 A 验证一致）。
- 写入 EXIF FocalLengthIn35mmFilm=21（SHARP 从 EXIF 读焦距，无 EXIF 默认 30mm 会几何失真）。
- yaw_deg 为相对 ERP 水平中心的角度偏移（默认 0，即全景正前方）。
"""
import sys
import numpy as np
import piexif
from PIL import Image

erp_path, out_path = sys.argv[1], sys.argv[2]
yaw_deg = float(sys.argv[3]) if len(sys.argv) > 3 else 0.0

im = np.asarray(Image.open(erp_path).convert('RGB')).astype(np.float32)
H, W, _ = im.shape
fov_h, fov_v = 80, 55
ow, oh = 1024, 704
fx = (ow / 2) / np.tan(np.radians(fov_h / 2))
fy = (oh / 2) / np.tan(np.radians(fov_v / 2))
xs = (np.arange(ow) - ow / 2) / fx
ys = (np.arange(oh) - oh / 2) / fy
dx, dy = np.meshgrid(xs, ys)
base_lon = np.arctan2(dx, 1.0)
lat = np.arctan2(dy, np.sqrt(dx * dx + 1))
lon = base_lon + np.radians(yaw_deg)
sx = np.clip(((0.5 + lon / (2 * np.pi)) * W).astype(int) % W, 0, W - 1)
sy = np.clip(((0.5 - lat / np.pi) * H).astype(int), 0, H - 1)
out = im[sy, sx].astype(np.uint8)
img = Image.fromarray(out)
exif = {'0th': {}, 'Exif': {piexif.ExifIFD.FocalLengthIn35mmFilm: 21}, 'GPS': {}, '1st': {}, 'thumbnail': None}
img.save(out_path, exif=piexif.dump(exif))
print(f'cropped {erp_path} -> {out_path} ({ow}x{oh}, yaw={yaw_deg})')
