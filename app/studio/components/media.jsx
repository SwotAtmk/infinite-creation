import { useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { FileAudio, Film, Image as ImageIcon, Minimize2, UploadCloud, ZoomIn, ZoomOut } from 'lucide-react';
import { useDropFiles } from '../lib/hooks.js';
import { ASSET_CATEGORY_LABEL } from '../lib/shared.js';
import { Modal } from './overlays.jsx';
import { fileUrl } from '../lib/format.js';
import { Badge } from './ui.jsx';

export function FileDrop({ onFiles, accept, multiple = false, title = '拖拽文件到这里', hint, icon: Icon = UploadCloud, compact = false, className }) {
  const inputRef = useRef(null);
  const { over, bind } = useDropFiles((files) => onFiles(multiple ? files : files.slice(0, 1)));
  return (
    <div
      {...bind}
      onClick={() => inputRef.current?.click()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
      }}
      className={clsx(
        'group flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed text-center transition-all duration-200',
        compact ? 'px-4 py-4' : 'px-6 py-7',
        over
          ? 'border-[color-mix(in_srgb,var(--accent)_60%,transparent)] bg-[color-mix(in_srgb,var(--accent)_8%,transparent)]'
          : 'border-[var(--line-strong)] bg-white/[0.02] hover:border-[color-mix(in_srgb,var(--accent)_40%,transparent)] hover:bg-white/[0.035]',
        className,
      )}
    >
      <div
        className={clsx(
          'flex items-center justify-center rounded-xl border border-[var(--line)] bg-white/[0.04] text-[var(--fg-3)] transition-colors group-hover:text-[var(--accent)]',
          compact ? 'h-8 w-8' : 'h-10 w-10',
        )}
      >
        <Icon size={compact ? 15 : 18} />
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="text-[12.5px] font-medium text-[var(--fg-2)]">{title}</span>
        {hint ? <span className="text-[11px] leading-relaxed text-[var(--fg-3)]">{hint}</span> : null}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files || [])];
          if (files.length) onFiles(multiple ? files : files.slice(0, 1));
          e.target.value = '';
        }}
      />
    </div>
  );
}

// 下限 25%：允许缩到适应窗口之下（弹窗里的图通常已缩小到窗口内，100% 指适应窗口的比例）
const LIGHTBOX_MIN_SCALE = 0.25;
const LIGHTBOX_MAX_SCALE = 8;

export function ImageLightbox({ open, onOpenChange, src, title, subtitle }) {
  const viewportRef = useRef(null);
  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef(null);
  const zoomAtRef = useRef(null);
  const wheelCleanupRef = useRef(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const apply = useCallback((s, o) => {
    scaleRef.current = s;
    offsetRef.current = o;
    setScale(s);
    setOffset(o);
  }, []);

  // 以视口中心为原点，把平移量限制在缩放后的图片范围内，避免拖丢
  const clampOffset = useCallback((o, s) => {
    const el = viewportRef.current;
    const img = el && el.firstElementChild;
    if (!el || !img) return o;
    const maxX = Math.max(0, (img.offsetWidth * s - el.clientWidth) / 2);
    const maxY = Math.max(0, (img.offsetHeight * s - el.clientHeight) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, o.x)),
      y: Math.min(maxY, Math.max(-maxY, o.y)),
    };
  }, []);

  // 关闭或切换图片时复位缩放
  useEffect(() => {
    if (!open) apply(1, { x: 0, y: 0 });
  }, [open, src, apply]);

  // 以鼠标位置为锚点缩放：保持光标下的图像内容不动，实现「局部放大」
  const zoomAt = useCallback((clientX, clientY, factor) => {
    const el = viewportRef.current;
    if (!el) return;
    const prev = scaleRef.current;
    const next = Math.min(LIGHTBOX_MAX_SCALE, Math.max(LIGHTBOX_MIN_SCALE, prev * factor));
    if (next === prev) return;
    const rect = el.getBoundingClientRect();
    const px = clientX - rect.left - rect.width / 2;
    const py = clientY - rect.top - rect.height / 2;
    const o = next === LIGHTBOX_MIN_SCALE
      ? { x: 0, y: 0 }
      : {
          x: px - ((px - offsetRef.current.x) / prev) * next,
          y: py - ((py - offsetRef.current.y) / prev) * next,
        };
    apply(next, clampOffset(o, next));
  }, [apply, clampOffset]);

  // latest-ref：让 ref callback 里的 wheel 监听始终调用最新的 zoomAt
  useEffect(() => {
    zoomAtRef.current = zoomAt;
  });

  // wheel 必须用非被动监听才能 preventDefault，避免弹窗体跟着滚动。
  // 用 ref callback 挂载即绑定：Radix Portal 延迟一拍挂内容，useEffect 会错过时机。
  const setViewport = useCallback((node) => {
    viewportRef.current = node;
    if (wheelCleanupRef.current) {
      wheelCleanupRef.current();
      wheelCleanupRef.current = null;
    }
    if (!node) return;
    const onWheel = (e) => {
      e.preventDefault();
      if (zoomAtRef.current) zoomAtRef.current(e.clientX, e.clientY, e.deltaY < 0 ? 1.2 : 1 / 1.2);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    wheelCleanupRef.current = () => node.removeEventListener('wheel', onWheel);
  }, []);

  function zoomCenter(factor) {
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  function reset() {
    apply(1, { x: 0, y: 0 });
  }

  function onPointerDown(e) {
    if (scaleRef.current <= 1) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, baseX: offsetRef.current.x, baseY: offsetRef.current.y };
    setDragging(true);
  }

  function onPointerMove(e) {
    const d = dragRef.current;
    if (!d) return;
    const s = scaleRef.current;
    apply(s, clampOffset({ x: d.baseX + e.clientX - d.x, y: d.baseY + e.clientY - d.y }, s));
  }

  function onPointerUp(e) {
    dragRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture && e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  const zoomed = scale > 1;
  const ctrlBtn = 'flex h-7 w-7 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/10 disabled:opacity-35 disabled:hover:bg-transparent';

  return (
    <Modal open={open} onOpenChange={onOpenChange} size="5xl" hideClose bodyClassName="flex flex-col items-center gap-3 bg-black/40 px-4 py-5">
      {src ? (
        <>
          <div ref={setViewport} className="relative flex h-[72vh] w-full items-center justify-center overflow-hidden rounded-lg">
            <img
              src={src}
              alt={title || ''}
              draggable={false}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onDoubleClick={(e) => zoomAt(e.clientX, e.clientY, zoomed ? 1 / scale : 2.5)}
              style={{ transform: 'translate(' + offset.x + 'px, ' + offset.y + 'px) scale(' + scale + ')' }}
              className={clsx(
                'max-h-full max-w-full select-none object-contain shadow-2xl',
                zoomed ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in',
              )}
            />
            <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/10 bg-black/60 px-1.5 py-1 backdrop-blur">
              <button type="button" aria-label="缩小" className={ctrlBtn} disabled={scale <= LIGHTBOX_MIN_SCALE} onClick={() => zoomCenter(1 / 1.5)}>
                <ZoomOut size={14} />
              </button>
              <button
                type="button"
                aria-label="重置缩放"
                title="重置缩放"
                onClick={reset}
                className="min-w-[48px] rounded-full px-1 font-mono text-[11px] text-white/85 transition-colors hover:bg-white/10"
              >
                {Math.round(scale * 100) + '%'}
              </button>
              <button type="button" aria-label="放大" className={ctrlBtn} disabled={scale >= LIGHTBOX_MAX_SCALE} onClick={() => zoomCenter(1.5)}>
                <ZoomIn size={14} />
              </button>
              <button type="button" aria-label="适应窗口" title="适应窗口" className={ctrlBtn} disabled={scale === 1} onClick={reset}>
                <Minimize2 size={13} />
              </button>
            </div>
            <span className="pointer-events-none absolute right-3 top-3 rounded-full bg-black/45 px-2 py-1 text-[10px] text-white/60 backdrop-blur">
              滚轮缩放 · 双击放大{zoomed ? ' · 拖动平移' : ''}
            </span>
          </div>
          {title ? (
            <div className="flex items-center gap-2 pb-1">
              <span className="text-[13px] font-medium text-[var(--fg)]">{title}</span>
              {subtitle ? <Badge>{subtitle}</Badge> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </Modal>
  );
}

// 素材缩略：视频 > 图片 > 音频 > 占位。样式交给调用方控制宽高。
export function AssetMedia({ projectId, asset, className, onPreview, showAudio = true }) {
  const common = clsx('h-full w-full object-cover', className);
  if (asset?.video_path) {
    return <video className={common} src={fileUrl(projectId, asset.video_path)} controls preload="metadata" />;
  }
  if (asset?.image_path) {
    return (
      <img
        className={clsx(common, onPreview && 'cursor-zoom-in')}
        src={fileUrl(projectId, asset.image_path)}
        alt={asset.name || ''}
        loading="lazy"
        onClick={onPreview}
      />
    );
  }
  const audioSrc = asset?.audio_path || asset?.voice_ref;
  if (audioSrc && showAudio) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[radial-gradient(120%_120%_at_30%_0%,rgba(255,255,255,.05),transparent_60%)] p-3">
        <FileAudio size={18} className="text-[var(--fg-3)]" />
        <audio src={fileUrl(projectId, audioSrc)} controls className="h-8 w-full" />
      </div>
    );
  }
  const Icon = asset?.category === 'video' ? Film : asset?.category === 'voice' || asset?.category === 'music' || asset?.category === 'sfx' ? FileAudio : ImageIcon;
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[var(--fg-4)]">
      <Icon size={18} />
      <span className="text-[10.5px]">{ASSET_CATEGORY_LABEL[asset?.category] || asset?.category || '暂无预览'}</span>
    </div>
  );
}

export function AudioLine({ projectId, path, className }) {
  if (!path) return null;
  return <audio src={fileUrl(projectId, path)} controls preload="metadata" className={clsx('h-9 w-full', className)} />;
}
