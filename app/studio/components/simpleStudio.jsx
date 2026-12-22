// 简单工作台共享逻辑：用户不感知项目，自动复用/创建该类型的隐藏项目，
// 并轮询资产与任务，把生成结果以统一卡片展示。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { Download, FileAudio, Maximize2, RefreshCw, Square, Trash2, X } from 'lucide-react';
import { api } from '../lib/api.js';
import { fileUrl, STATUS_TEXT } from '../lib/format.js';
import { Button, EmptyState, Skeleton, Spinner, StatusPill } from './ui.jsx';
import { ImageLightbox } from './media.jsx';
import { Modal } from './overlays.jsx';
import { useToast } from './toast.jsx';

const ACTIVE = new Set(['running', 'queued']);

export function useAutoProject(type, defaultName) {
  const [projectId, setProjectId] = useState('');
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await api.get('/api/projects?type=' + type + '&pageSize=1');
        const first = (r.items || [])[0];
        if (cancelled) return;
        if (first) {
          setProjectId(first.id);
          return;
        }
        const p = await api.post('/api/projects', { name: defaultName + '-1', type });
        if (!cancelled) setProjectId(p.id);
      } catch {
        // 忽略：生成时若仍未就绪会给出提示
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [type, defaultName]);
  return projectId;
}

export function useAssets(projectId, category) {
  const [assets, setAssets] = useState([]);
  // 首屏加载中：项目 id 就绪且首次请求返回前为 true，列表先显示微光骨架
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => {
    if (!projectId) {
      setAssets([]);
      return Promise.resolve();
    }
    return api
      .get('/api/projects/' + projectId + '/assets?category=' + category)
      // 生成结果按时间倒序：最新生成的在最前面
      .then((a) => setAssets(Array.isArray(a)
        ? [...a].sort((x, y) => (y.created_at || 0) - (x.created_at || 0) || (y.updated_at || 0) - (x.updated_at || 0))
        : []))
      .catch(() => setAssets([]))
      .finally(() => setLoading(false));
  }, [projectId, category]);

  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);

  return { assets, reload: load, loading };
}

export function useJobs(projectId) {
  const [jobs, setJobs] = useState([]);
  const load = useCallback(() => {
    if (!projectId) {
      setJobs([]);
      return Promise.resolve();
    }
    return api
      .get('/api/projects/' + projectId + '/jobs')
      .then((j) => setJobs(Array.isArray(j) ? j : []))
      .catch(() => setJobs([]));
  }, [projectId]);

  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);

  return { jobs, reloadJobs: load };
}

export function activeJobForAsset(jobs, assetId) {
  return (jobs || []).find((j) => ACTIVE.has(j.status) && j.checkpoint && j.checkpoint.subject === assetId) || null;
}

export function FilePill({ children, onRemove }) {
  return (
    <span className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-[var(--line)] bg-white/[0.03] pl-2.5 pr-1 text-[11.5px] text-[var(--fg-2)]">
      <span className="truncate">{children}</span>
      <button
        type="button"
        aria-label="移除"
        onClick={onRemove}
        className="rounded-full p-0.5 text-[var(--fg-3)] transition-colors hover:bg-white/[0.08] hover:text-[var(--fg)]"
      >
        <X size={11} />
      </button>
    </span>
  );
}

export function MediaCard({ projectId, asset, kind, activeJobId, onRetry, onChanged, masonry = false }) {
  const toast = useToast();
  const [detailOpen, setDetailOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState('');

  const path = kind === 'image' ? asset.image_path : kind === 'video' ? asset.video_path : asset.audio_path || asset.voice_ref;
  const url = path ? fileUrl(projectId, path) : '';
  const status = asset.status;
  const generating = status === 'generating' || status === 'running' || (status === 'pending' && !!activeJobId);
  // 瀑布流（masonry）：图片/视频出片后按素材原始宽高比撑开卡片；生成中与音频仍用固定比例占位
  const natural = masonry && !generating && !!url && (kind === 'image' || kind === 'video');
  const hasRetryInput = !!(asset.prompt || (asset.params && Object.keys(asset.params).length));
  const canRetry = !!onRetry && !generating && hasRetryInput;
  // 背景音乐：POST /music 会把 music-caption-rewriter 的结构化结果缓存在 params.caption_rewrite。
  const musicRewrite = asset.category === 'music' ? (asset.params && asset.params.caption_rewrite) || null : null;
  const paramsView = { ...(asset.params || {}) };
  delete paramsView.caption_rewrite;

  async function stopJob() {
    if (!activeJobId) return;
    setBusy('stop');
    try {
      await api.post('/api/projects/' + projectId + '/jobs/' + activeJobId + '/cancel');
      toast.success('已停止任务');
      onChanged && onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy('');
    }
  }

  async function remove() {
    if (!(await toast.confirm('删除「' + asset.name + '」？删除后不可恢复。', { danger: true }))) return;
    setBusy('del');
    try {
      await api.del('/api/projects/' + projectId + '/assets/' + asset.id);
      toast.success('已删除');
      onChanged && onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy('');
    }
  }

  async function retry() {
    setBusy('retry');
    try {
      await onRetry(asset);
      onChanged && onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <article className="panel flex flex-col overflow-hidden">
      <div className={clsx('relative flex items-center justify-center overflow-hidden bg-black/35', natural ? '' : 'aspect-video')}>
        {generating ? (
          <div className="flex flex-col items-center gap-2 text-[var(--fg-3)]">
            <Spinner size={16} />
            <span className="text-[11px]">生成中…</span>
          </div>
        ) : url ? (
          kind === 'image' ? (
            <button
              type="button"
              onClick={() => setPreviewOpen(true)}
              aria-label={'放大查看 ' + asset.name}
              className="group/img relative flex h-full w-full items-center justify-center"
            >
              <img src={url} alt={asset.name} loading="lazy" className={clsx('cursor-zoom-in', natural ? 'block h-auto w-full' : 'h-full w-full object-contain')} />
              <span className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1 rounded-md border border-white/10 bg-black/55 px-1.5 py-1 text-[10px] text-white/85 opacity-0 backdrop-blur transition-opacity group-hover/img:opacity-100">
                <Maximize2 size={10} /> 查看大图
              </span>
            </button>
          ) : kind === 'video' ? (
            <video src={url} controls preload="metadata" className={clsx('bg-black', natural ? 'block h-auto w-full' : 'h-full w-full object-contain')} />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-3">
              <FileAudio size={18} className="text-[var(--fg-3)]" />
              <audio src={url} controls preload="metadata" className="h-8 w-full" />
            </div>
          )
        ) : (
          <span className="text-[11.5px] text-[var(--fg-4)]">{status === 'failed' ? '生成失败' : '暂无产物'}</span>
        )}
        <div className="absolute left-2.5 top-2.5">
          <StatusPill status={status}>{STATUS_TEXT[status] || status || '排队中'}</StatusPill>
        </div>
      </div>

      <div className="flex flex-col gap-2 p-3">
        <span className="truncate text-[13px] font-medium text-[var(--fg)]" title={asset.name}>
          {asset.name}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="secondary" size="xs" onClick={() => setDetailOpen(true)}>
            详情
          </Button>
          {generating && activeJobId ? (
            <Button variant="secondary" size="xs" disabled={!!busy} onClick={stopJob}>
              <Square size={10} /> {busy === 'stop' ? '停止中…' : '停止'}
            </Button>
          ) : null}
          {canRetry ? (
            <Button variant="secondary" size="xs" disabled={!!busy} onClick={retry}>
              <RefreshCw size={10} /> {busy === 'retry' ? '提交中…' : '重试'}
            </Button>
          ) : null}
          {url && status === 'done' ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              download
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--line)] bg-white/[0.04] px-2.5 text-[12px] font-medium text-[var(--fg)] transition-colors hover:border-[var(--line-strong)] hover:bg-white/[0.07]"
            >
              <Download size={11} /> 下载
            </a>
          ) : null}
          <Button
            variant="ghost"
            size="xs"
            className={clsx('ml-auto', !activeJobId && 'text-[var(--fg-3)] hover:text-[var(--danger)]')}
            disabled={!!busy || !!activeJobId}
            onClick={remove}
          >
            <Trash2 size={11} />
          </Button>
        </div>
      </div>

      <Modal
        open={detailOpen}
        onOpenChange={setDetailOpen}
        title="结果详情"
        description={asset.name}
        size="lg"
        footer={
          <Button variant="secondary" size="md" onClick={() => setDetailOpen(false)}>
            关闭
          </Button>
        }
      >
        <div className="flex flex-col gap-3 text-[12px] leading-relaxed text-[var(--fg-2)]">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={status}>{STATUS_TEXT[status] || status || '排队中'}</StatusPill>
            <span className="text-[11px] text-[var(--fg-3)]">{asset.category}</span>
          </div>
          <div>
            <span className="text-[var(--fg-4)]">提示词</span>
            <div className="logbox mt-1 max-h-[150px]">{asset.prompt || '（无）'}</div>
          </div>
          {musicRewrite && musicRewrite.caption && musicRewrite.caption !== asset.prompt ? (
            <div>
              <span className="text-[var(--fg-4)]">AI 优化后的描述（music-caption-rewriter）</span>
              <div className="logbox mt-1 max-h-[220px]">{musicRewrite.caption}</div>
            </div>
          ) : null}
          {asset.category === 'music' ? (
            <div>
              <span className="text-[var(--fg-4)]">歌词</span>
              <div className="logbox mt-1 max-h-[220px]">{asset.lyrics || '（纯音乐）'}</div>
            </div>
          ) : null}
          <div>
            <span className="text-[var(--fg-4)]">生成参数</span>
            <div className="logbox mt-1 max-h-[190px] text-[11px]">{JSON.stringify(paramsView, null, 2)}</div>
          </div>
          {path ? (
            <div className="text-[11px] text-[var(--fg-3)]">
              文件：<span className="break-all">{path}</span>
            </div>
          ) : null}
        </div>
      </Modal>

      <ImageLightbox open={previewOpen} onOpenChange={setPreviewOpen} src={url} title={asset.name} />
    </article>
  );
}

const SKELETON_RATIOS = ['aspect-[3/4]', 'aspect-video', 'aspect-square', 'aspect-[4/5]'];

function SkeletonCard({ ratio }) {
  return (
    <div className="panel overflow-hidden">
      <Skeleton className={clsx('w-full rounded-none', ratio)} />
      <div className="flex flex-col gap-2 p-3">
        <Skeleton className="h-3.5 w-2/3" />
        <Skeleton className="h-3 w-1/3" />
      </div>
    </div>
  );
}

// 列表首屏骨架：微光扫过动画，瀑布流模式用错落宽高比贴近真实布局
function MediaSkeletons({ masonry, count = 8 }) {
  const items = Array.from({ length: count }, (_, i) => ({
    id: i,
    ratio: masonry ? SKELETON_RATIOS[i % SKELETON_RATIOS.length] : 'aspect-video',
  }));
  if (!masonry) {
    return (
      <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(250px,1fr))]">
        {items.map((it) => <SkeletonCard key={it.id} ratio={it.ratio} />)}
      </div>
    );
  }
  return <MasonryGrid items={items} getKey={(it) => it.id} renderItem={(it) => <SkeletonCard ratio={it.ratio} />} />;
}

export function MediaGrid({ projectId, assets, kind, jobs, onRetry, onChanged, icon: Icon, emptyTitle = '暂无生成结果', emptyDescription, masonry = false, loading = false }) {
  if (loading && !assets.length) {
    return <MediaSkeletons masonry={masonry} />;
  }
  if (!assets.length) {
    return (
      <div className="panel">
        <EmptyState icon={Icon} title={emptyTitle} description={emptyDescription} />
      </div>
    );
  }
  if (masonry) {
    // 瀑布流：按时间序放入最矮列（行优先），图片/视频按原始宽高比撑开卡片
    return (
      <MasonryGrid items={assets} getKey={(a) => a.id} renderItem={(a) => {
        const job = activeJobForAsset(jobs, a.id);
        return (
          <MediaCard
            projectId={projectId}
            asset={a}
            kind={kind}
            activeJobId={job ? job.id : ''}
            onRetry={onRetry}
            onChanged={onChanged}
            masonry
          />
        );
      }} />
    );
  }
  return (
    <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(250px,1fr))]">
      {assets.map((a) => {
        const job = activeJobForAsset(jobs, a.id);
        return (
          <MediaCard
            key={a.id}
            projectId={projectId}
            asset={a}
            kind={kind}
            activeJobId={job ? job.id : ''}
            onRetry={onRetry}
            onChanged={onChanged}
          />
        );
      })}
    </div>
  );
}

// 行序瀑布流：严格按阅读顺序填充——第 1~N 个填第一行（左→右），接着填第二行，从上往下。
// 每列独立纵向堆叠，卡片高度仍随素材原始宽高比错落；列数随容器宽度变化。
export function MasonryGrid({ items, getKey, renderItem, className, maxCols = 4 }) {
  const containerRef = useRef(null);
  const [cols, setCols] = useState(1);

  // 列数随容器宽度变化（与原 sm/lg/xl 断点视觉一致）；maxCols 限制上限（大卡片场景用）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width;
      const raw = w < 560 ? 1 : w < 840 ? 2 : w < 1060 ? 3 : 4;
      const next = Math.min(raw, maxCols);
      setCols((prev) => (prev === next ? prev : next));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [maxCols]);

  // 第 i 个进第 (i % cols) 列：先填满一行再填下一行
  const buckets = useMemo(() => {
    const out = Array.from({ length: cols }, () => []);
    items.forEach((it, i) => {
      out[i % cols].push({ key: String(getKey(it, i)), node: renderItem(it, i) });
    });
    return out;
  }, [items, cols, getKey, renderItem]);

  if (!items.length) return null;
  return (
    <div ref={containerRef} className={clsx('flex items-start gap-4', className)}>
      {buckets.map((col, ci) => (
        <div key={ci} className="flex min-w-0 flex-1 flex-col gap-4">
          {col.map(({ key, node }) => (
            <div key={key}>{node}</div>
          ))}
        </div>
      ))}
    </div>
  );
}
