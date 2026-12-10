import { useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { ArrowUpRight, Clapperboard, Film, Image as ImageIcon, Layers, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { api, uploadForm } from '../lib/api.js';
import { fileUrl, fmtRelative, STATUS_TEXT } from '../lib/format.js';
import {
  STYLE_CUSTOM,
  resolveStyle,
  VIDEO_RESOLUTION_CUSTOM,
  IMAGE_RESOLUTION_ITEMS,
  PROJECT_TYPE_LABEL,
} from '../lib/shared.js';
import { RESOLUTION_SELECT_ITEMS, RATIO_SELECT_ITEMS, MetaItem } from '../components/visuals.jsx';
import { Badge, Button, EmptyState, Field, Input, Select, Skeleton, StatusPill, Switch, Textarea } from '../components/ui.jsx';
import { Drawer, FormSection } from '../components/overlays.jsx';
import ReferencePicker from '../components/ReferencePicker.jsx';
import StylePicker, { StyleChip } from '../components/StylePicker.jsx';
import { MediaCard, MasonryGrid } from '../components/simpleStudio.jsx';
import { useToast } from '../components/toast.jsx';

const PAGE_SIZE = 10;
// 作品集瀑布流懒加载：每页 20 条，滚动到底部再取下一页
const WORKS_PAGE_SIZE = 20;

// 一条素材该用哪种播放器渲染：优先看已有产物，未出片时按分类兜底。
function workKind(a) {
  if (a.image_path) return 'image';
  if (a.video_path) return 'video';
  if (a.audio_path || a.voice_ref) return 'audio';
  if (a.category === 'video') return 'video';
  if (a.category === 'voice' || a.category === 'music' || a.category === 'sfx') return 'audio';
  return 'image';
}
const QUEUE_KIND_LABEL = {
  t2i: '资产图', i2i: '资产图', image: '资产图',
  r2v: '分镜视频', i2v: '分镜视频', video: '分镜视频',
  tts: '音色', voice: '音色', music: '背景音乐', export: '合成/导出',
};

export default function ProjectsPage({ onOpen, type = '', showTypeFilter = false, showCreate = true, publicMode = false, features = {} }) {
  const toast = useToast();
  // 作品集不分类型：直接铺开全部作品；Agent 工作台仍按 type 过滤项目
  const typeParam = showTypeFilter ? '' : type;
  const [projects, setProjects] = useState([]);
  const [meta, setMeta] = useState({ total: 0 });
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const pageRef = useRef(1);
  const sentinelRef = useRef(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [vision, setVision] = useState(false);
  const [defaults, setDefaults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState(null);
  // 作品集（showTypeFilter）：跨项目汇总各创作类型的生成结果，而不是每个分类只显示一个项目
  const isPortfolio = showTypeFilter;
  const [works, setWorks] = useState([]);
  const [worksTotal, setWorksTotal] = useState(0);
  const [worksLoading, setWorksLoading] = useState(false);
  const [worksHasMore, setWorksHasMore] = useState(false);
  const [worksLoadingMore, setWorksLoadingMore] = useState(false);
  const worksPageRef = useRef(0);
  // Agent 项目在作品集里仍按项目卡片展示；单独拉全量，避免被其它类型的项目挤出第一页
  const [agentProjects, setAgentProjects] = useState([]);
  const [agentLoading, setAgentLoading] = useState(false);
  // 3D导演台工程同样按项目卡片展示（无生成作品记录，需单独拉取）
  const [directorProjects, setDirectorProjects] = useState([]);
  const [directorLoading, setDirectorLoading] = useState(false);

  // 一个内容框：自动模式当小说原文，剧本模式当剧本内容
  const [form, setForm] = useState({ name: '', novel: '', scriptMode: 'auto', style: '', customStyle: '', res: '480P', ratio: '16:9', cw: '', ch: '', imageRes: '1K', enableBgm: true, enableSubtitles: true });
  const [refs, setRefs] = useState([]);
  // 上传 txt 的解析结果（不在输入框预览全文，创建时优先使用它）
  const novelFileRef = useRef(null);
  const [uploadedNovel, setUploadedNovel] = useState(null);
  const [novelBusy, setNovelBusy] = useState(false);

  const query = (page) =>
    '/api/projects?page=' + page + '&pageSize=' + PAGE_SIZE + (typeParam ? '&type=' + encodeURIComponent(typeParam) : '');

  const load = useCallback(() => {
    setLoading(true);
    pageRef.current = 1;
    return api
      .get(query(1))
      .then((r) => {
        setProjects(r.items || []);
        setMeta({ total: r.total || 0 });
        setHasMore(!!r.hasMore);
      })
      .catch((e) => toast.error(e.message))
      .finally(() => setLoading(false));
  }, [typeParam]);

  const loadMore = useCallback(() => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    const next = pageRef.current + 1;
    return api
      .get(query(next))
      .then((r) => {
        pageRef.current = next;
        setProjects((prev) => [...prev, ...(r.items || [])]);
        setHasMore(!!r.hasMore);
      })
      .catch((e) => toast.error(e.message))
      .finally(() => setLoadingMore(false));
  }, [loadingMore, hasMore, typeParam]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    api
      .get('/api/config')
      .then((c) => {
        setVision(!!c?.llm?.vision);
        setDefaults(c?.projectDefaults || null);
      })
      .catch(() => {});
  }, []);

  // 配置里的「新建项目默认配置」加载后，应用到尚未开始填写的创建表单初值。
  useEffect(() => {
    if (!defaults) return;
    setForm((f) => {
      if (f.name || f.novel) return f;
      return {
        ...f,
        scriptMode: defaults.autoScript === false ? 'own' : f.scriptMode,
        res: defaults.resolution || f.res,
        ratio: defaults.aspectRatio || f.ratio,
        cw: defaults.width ? String(defaults.width) : f.cw,
        ch: defaults.height ? String(defaults.height) : f.ch,
        enableBgm: defaults.enableBgm !== false,
        enableSubtitles: defaults.enableSubtitles !== false,
      };
    });
  }, [defaults]);

  const loadWorks = useCallback(() => {
    if (!isPortfolio) {
      setWorks([]);
      setWorksTotal(0);
      setWorksHasMore(false);
      worksPageRef.current = 0;
      return Promise.resolve();
    }
    setWorksLoading(true);
    worksPageRef.current = 1;
    return api
      .get('/api/works?page=1&pageSize=' + WORKS_PAGE_SIZE)
      .then((r) => {
        setWorks(r.items || []);
        setWorksTotal(r.total || 0);
        setWorksHasMore(!!r.hasMore);
      })
      .catch((e) => toast.error(e.message))
      .finally(() => setWorksLoading(false));
  }, [isPortfolio]);

  // 滚动到底部时取下一页并去重追加（分页间隙里 updated_at 变动可能让同一条跨页重复）
  const loadMoreWorks = useCallback(() => {
    if (!isPortfolio || worksLoadingMore || !worksHasMore) return;
    setWorksLoadingMore(true);
    const next = worksPageRef.current + 1;
    return api
      .get('/api/works?page=' + next + '&pageSize=' + WORKS_PAGE_SIZE)
      .then((r) => {
        worksPageRef.current = next;
        setWorks((prev) => {
          const seen = new Set(prev.map((w) => w.id));
          return [...prev, ...(r.items || []).filter((w) => !seen.has(w.id))];
        });
        setWorksHasMore(!!r.hasMore);
      })
      .catch((e) => toast.error(e.message))
      .finally(() => setWorksLoadingMore(false));
  }, [isPortfolio, worksLoadingMore, worksHasMore]);

  // 刷新已加载的各页（轮询 / 删除 / 重试后用）：不把已翻开的列表缩回第一页
  const refreshWorks = useCallback(() => {
    if (!isPortfolio || worksLoading) return Promise.resolve();
    const pages = Math.max(1, worksPageRef.current);
    return Promise.all(
      Array.from({ length: pages }, (_, i) => api.get('/api/works?page=' + (i + 1) + '&pageSize=' + WORKS_PAGE_SIZE)),
    )
      .then((rs) => {
        const merged = [];
        const seen = new Set();
        for (const r of rs) {
          for (const w of r.items || []) {
            if (seen.has(w.id)) continue;
            seen.add(w.id);
            merged.push(w);
          }
        }
        setWorks(merged);
        setWorksTotal(rs[0] ? rs[0].total || 0 : 0);
        setWorksHasMore(!!(rs[pages - 1] && rs[pages - 1].hasMore));
      })
      .catch(() => {});
  }, [isPortfolio, worksLoading]);

  // 滚动到底部的哨兵：作品集翻作品页，项目列表翻项目页
  const sentinelAction = isPortfolio ? loadMoreWorks : loadMore;
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && sentinelAction(), { rootMargin: '240px' });
    io.observe(el);
    return () => io.disconnect();
  }, [sentinelAction]);

  useEffect(() => {
    setWorks([]);
    setWorksTotal(0);
    loadWorks();
  }, [loadWorks]);

  const loadAgentProjects = useCallback(() => {
    if (!isPortfolio) return Promise.resolve();
    setAgentLoading(true);
    return api
      .get('/api/projects?type=agent&pageSize=100')
      .then((r) => setAgentProjects(r.items || []))
      .catch((e) => toast.error(e.message))
      .finally(() => setAgentLoading(false));
  }, [isPortfolio]);

  useEffect(() => { loadAgentProjects(); }, [loadAgentProjects]);

  // 3D导演台工程同样按项目卡片展示（无生成作品记录，需单独拉取）
  const loadDirectorProjects = useCallback(() => {
    if (!isPortfolio) return Promise.resolve();
    setDirectorLoading(true);
    return api
      .get('/api/projects?type=director&pageSize=100')
      .then((r) => setDirectorProjects(r.items || []))
      .catch((e) => toast.error(e.message))
      .finally(() => setDirectorLoading(false));
  }, [isPortfolio]);

  useEffect(() => { loadDirectorProjects(); }, [loadDirectorProjects]);

  // 有作品在生成时定时刷新，让「生成中」自动变成成片，不必手动刷新页面
  const worksGenerating = works.filter((w) => ['generating', 'running', 'queued'].includes(w.status)).length;
  useEffect(() => {
    if (!worksGenerating) return undefined;
    const t = setInterval(refreshWorks, 4000);
    return () => clearInterval(t);
  }, [worksGenerating, refreshWorks]);

  // 作品集不分类：Agent 项目、导演台工程与各类型作品按更新时间倒序铺成一条流
  const feed = [
    ...agentProjects.map((p) => ({ kind: 'project', at: p.updatedAt || 0, project: p })),
    ...directorProjects.map((p) => ({ kind: 'project', at: p.updatedAt || 0, project: p })),
    ...works.map((w) => ({ kind: 'work', at: w.updated_at || 0, work: w })),
  ].sort((a, b) => b.at - a.at);

  // 作品集首屏：项目 + Agent 项目 + 导演台工程 + 作品都还没回来时显示骨架；轮询刷新时不闪骨架
  const listLoading = loading || (isPortfolio && (agentLoading || directorLoading || worksLoading) && !feed.length);

  const running = projects.filter((p) => p.status === 'running').length;
  const assets = projects.reduce((n, p) => n + (p.assetCount || 0), 0);
  const shots = projects.reduce((n, p) => n + (p.shotCount || 0), 0);

  function openCreate() {
    if (features.createProject === false) return;
    setCreateOpen(true);
  }

  // 上传 txt：交给后端解析（不在 textarea 里预览全文），只保留统计与正文用于创建
  async function pickNovelFile(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = ''; // 允许重复选择同名文件
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    setNovelBusy(true);
    try {
      const r = await uploadForm('/api/novel/parse', fd);
      setUploadedNovel({ name: file.name, novel: r.novel || '', chars: r.chars || 0, chapterCount: r.chapterCount || 0 });
      // 项目名还空着时，用文件名兜底，省一步输入
      setForm((f) => (f.name.trim() ? f : { ...f, name: f.name || file.name.replace(/\.txt$/i, '') }));
    } catch (err) {
      toast.error('上传小说失败：' + err.message);
    } finally {
      setNovelBusy(false);
    }
  }

  async function create() {
    if (!form.name.trim() || !(uploadedNovel?.novel || form.novel.trim())) return;
    setBusy(true);
    try {
      const content = uploadedNovel ? uploadedNovel.novel : form.novel;
      const ownScript = form.scriptMode === 'own';
      const p = await api.post('/api/projects', {
        name: form.name.trim(),
        // 剧本模式：内容即剧本（只建 1 章）；否则内容即小说原文（按章节标题拆章）
        novel: ownScript ? '' : content,
        script: ownScript ? content : '',
        auto_script: !ownScript,
        style: resolveStyle(form.style, form.customStyle),
        video_resolution: form.res,
        video_aspect_ratio: form.ratio,
        video_width: Number(form.cw) || 0,
        video_height: Number(form.ch) || 0,
        image_resolution: form.imageRes,
        enable_bgm: form.enableBgm,
        enable_subtitles: form.enableSubtitles,
      });
      load();
      // 项目已落库：参考图上传失败不能让用户以为创建失败，先提示再照样进入项目
      try {
        if (refs.length) {
          const chapters = await api.get('/api/projects/' + p.id + '/chapters');
          const chapterId = (chapters[0] && chapters[0].id) || '';
          // 拆成多章时参考图标记为共享：所有章节的生成都能用到（单章场景保持原行为）
          const shared = chapters.length > 1;
          for (const it of refs) {
            const fd = new FormData();
            fd.append('file', it.file);
            fd.append('mode', it.mode);
            fd.append('category', it.category || 'other');
            fd.append('chapter_id', chapterId);
            fd.append('description', it.description || '');
            if (shared) fd.append('shared', '1');
            await uploadForm('/api/projects/' + p.id + '/references', fd);
          }
        }
      } catch (e) {
        toast.error('项目已创建，但参考图上传失败：' + e.message + '（可在章节页重新上传）');
      }
      setCreateOpen(false);
      resetForm();
      onOpen(p);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  function resetForm() {
    setForm({
      name: '',
      novel: '',
      scriptMode: defaults?.autoScript === false ? 'own' : 'auto',
      style: '',
      customStyle: '',
      res: defaults?.resolution || '480P',
      ratio: defaults?.aspectRatio || '16:9',
      cw: defaults?.width ? String(defaults.width) : '',
      ch: defaults?.height ? String(defaults.height) : '',
      imageRes: defaults?.imageResolution || '1K',
      enableBgm: defaults?.enableBgm !== false,
      enableSubtitles: defaults?.enableSubtitles !== false,
    });
    setRefs([]);
    setUploadedNovel(null);
  }

  async function del(p) {
    if (!(await toast.confirm('删除「' + p.name + '」及其所有素材与成片？此操作不可逆。', { danger: true }))) return;
    try {
      await api.del('/api/projects/' + p.id);
      toast.success('已删除');
      load();
      if (isPortfolio) loadAgentProjects();
    } catch (e) {
      toast.error(e.message);
    }
  }

  // 作品集里的「重试」按所属工作台重新提交：各类型的工作台入参不同，这里按 project_type 分流
  async function retryWork(w) {
    const base = '/api/projects/' + w.project_id;
    const p = w.params || {};
    switch (w.project_type) {
      case 'image':
        await api.post(base + '/assets/' + w.id + '/generate', { mode: p.mode === 'i2i' ? 'i2i' : 't2i', prompt: p.prompt || w.prompt || '' });
        break;
      case 'video':
        await api.post(base + '/video', {
          asset_id: w.id,
          mode: p.mode || 'reference',
          prompt: p.prompt || w.prompt || '',
          seconds: p.seconds,
          resolution: p.resolution,
          aspect_ratio: p.aspect_ratio,
          references: Array.isArray(p.references) ? p.references : [],
        });
        break;
      case 'music':
        await api.post(base + '/music', { asset_id: w.id });
        break;
      case 'tts':
        await api.post(base + '/assets/' + w.id + '/design-voice', { text: p.text || '', voice_description: p.voice_description || '' });
        break;
      case 'tts_clone':
        await api.post(base + '/assets/' + w.id + '/clone-voice', {
          text: p.text || '',
          ref_audio: p.ref_audio || '',
          ref_audio_project_id: p.ref_audio_project_id || '',
        });
        break;
      case 'digital_human':
        await api.post(base + '/digital-human', {
          asset_id: w.id,
          text: p.text || '',
          prompt: p.prompt || w.prompt || '',
          seconds: p.seconds,
          resolution: p.resolution,
          aspect_ratio: p.aspect_ratio,
          avatar: p.avatar || '',
          ref_audio: p.ref_audio || '',
          ref_audio_project_id: p.ref_audio_project_id || '',
        });
        break;
      case 'opuscar': {
        const body = { asset_id: w.id, style_slug: p.style_slug || '', prompt: w.prompt || '', references: Array.isArray(p.references) ? p.references : [] };
        if (p.style_slug === '__custom__') body.custom_style = p.custom_style || '';
        await api.post(base + '/opuscar', body);
        break;
      }
      default:
        throw new Error('该类型暂不支持在作品集重试');
    }
    toast.success('已重新提交生成任务');
  }

  const canCreate = !!form.name.trim() && !!(uploadedNovel?.novel || form.novel.trim());

  useEffect(() => {
    let alive = true;
    const pull = () =>
      api.get('/api/activity')
        .then((a) => { if (alive) setActivity(a); })
        .catch(() => {});
    pull();
    const t = setInterval(pull, 3000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const queueLabel = (q) => q?.subject || QUEUE_KIND_LABEL[q?.kind] || q?.kind || '渲染任务';

  return (
    <div className="flex animate-fade-up flex-col gap-7">
      <section className="flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="eyebrow">Workspace</p>
          <h1 className="display-title mt-2">{type === 'agent' ? 'Agent无限创作' : '作品集'}</h1>
          <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-[var(--fg-3)]">
            {type === 'agent'
              ? '一段小说交给 Agent，拆章节、建素材、写分镜、出视频。所有项目与经典界面共用同一份数据。'
              : '图片、视频、音乐、音色、数字人与秩影的全部生成结果，按时间从新到旧铺在一起。'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {showCreate && features.createProject !== false ? (
            <Button variant="primary" size="md" onClick={openCreate}>
              <Plus size={15} />
              新建项目
            </Button>
          ) : null}
        </div>
      </section>

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat icon={Layers} label="项目总数" value={meta.total} />
        <Stat icon={Sparkles} label="本页运行中" value={running} tone={running ? 'accent' : undefined} />
        <Stat icon={ImageIcon} label={isPortfolio ? '作品总数' : '本页资产'} value={isPortfolio ? worksTotal : assets} />
        <Stat icon={Film} label="本页分镜" value={shots} />
      </section>

      {activity?.jobs?.length ? (
        <section className="panel flex flex-col gap-2 p-3.5">
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-[12px] font-medium text-[var(--fg-2)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse-soft" />
              当前执行
            </span>
            <span className="text-[10.5px] text-[var(--fg-4)]">
              {activity.jobs.length} 个任务 · {activity.queue?.running || 0} 个渲染中
              {activity.queue?.waiting ? ' · ' + activity.queue.waiting + ' 个排队' : ''}
              {activity.agent?.limit > 0 ? ' · Agent ' + activity.agent.active + '/' + activity.agent.limit : ''}
              {activity.agent?.limit > 0 && activity.agent.waiting ? '（' + activity.agent.waiting + ' 等待）' : ''}
            </span>
          </div>
          <div className="flex flex-col gap-1">
            {activity.jobs.map((j) => (
              <button
                key={j.id}
                type="button"
                onClick={() => onOpen({ id: j.projectId })}
                className="flex min-w-0 items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/[0.04]"
              >
                <span className="flex min-w-0 items-center gap-2 text-[11.5px] text-[var(--fg-3)]">
                  <span className="shrink-0 font-medium text-[var(--fg-2)]">{j.projectName || j.projectId.slice(0, 8)}</span>
                  <span className="shrink-0 text-[var(--fg-4)]">·</span>
                  <span className="shrink-0">{j.chapter || '全部章节'}</span>
                  <span className="shrink-0 text-[var(--fg-4)]">·</span>
                  <span className="truncate">
                    {j.queue ? (QUEUE_KIND_LABEL[j.queue.kind] || j.queue.kind || '渲染') + ' · 正在渲染 ' + queueLabel(j.queue) : (j.phase || '准备中')}
                  </span>
                </span>
                <ArrowUpRight size={12} className="shrink-0 text-[var(--fg-4)]" />
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <section className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="m-0 text-[13px] font-semibold text-[var(--fg-2)]">{isPortfolio ? '全部作品' : '最近项目'}</h2>
          <span className="text-[11px] text-[var(--fg-4)]">
            {isPortfolio ? '已加载 ' + feed.length + ' / ' + ((worksTotal || 0) + agentProjects.length + directorProjects.length) + ' 件' : '已加载 ' + projects.length + ' / ' + (meta.total || '—')}
          </span>
        </div>

        {listLoading ? (
          <CardSkeletons masonry />
        ) : isPortfolio ? (
          feed.length ? (
            // 时间序瀑布流：按最矮列优先分配（行优先），新→旧从左到右、从上到下排列
            <MasonryGrid
              items={feed}
              getKey={(it) => (it.kind === 'project' ? 'p-' + it.project.id : 'w-' + it.work.id)}
              renderItem={(it) => (it.kind === 'project' ? (
                <ProjectCard
                  project={it.project}
                  showType
                  masonry
                  onOpen={onOpen}
                  onDelete={features.buttons?.delete !== false ? del : null}
                />
              ) : (
                <MediaCard
                  projectId={it.work.project_id}
                  asset={it.work}
                  kind={workKind(it.work)}
                  masonry
                  onRetry={retryWork}
                  onChanged={refreshWorks}
                />
              ))}
            />
          ) : (
            <div className="panel">
              <EmptyState
                icon={Clapperboard}
                title="还没有作品"
                description="在图片 / 视频 / 音乐 / 音色等创作类型的工作台生成内容后，结果会自动汇总到这里。"
              />
            </div>
          )
        ) : projects.length ? (
          <ProjectGrid
            projects={projects}
            showType={false}
            onOpen={onOpen}
            onDelete={features.buttons?.delete !== false ? del : null}
          />
        ) : (
          <div className="panel">
            <EmptyState
              icon={Clapperboard}
              title="还没有项目"
              description={type === 'agent' ? '粘贴一段小说或一句话描述故事，Agent 会从章节骨架开始，一路做到成片。' : '这里会汇总全部类型的项目；现在还没有任何项目。'}
              action={
                showCreate && features.createProject !== false ? (
                  <Button variant="primary" size="md" onClick={openCreate}>
                    <Plus size={15} /> 新建第一个项目
                  </Button>
                ) : null
              }
            />
          </div>
        )}

        {/* 滚动到底部加载下一页：作品集按 20 条/页翻作品，项目列表翻项目 */}
        <div ref={sentinelRef} className="flex items-center justify-center gap-2 py-2 text-[11px] text-[var(--fg-4)]">
          {isPortfolio
            ? (worksLoadingMore
                ? <Skeleton className="h-3 w-24" />
                : worksHasMore ? '向下滚动加载更多' : feed.length > 0 ? '已经到底了' : '')
            : (loadingMore
                ? <Skeleton className="h-3 w-24" />
                : hasMore ? '向下滚动加载更多' : projects.length > 0 ? '已经到底了' : '')}
        </div>
      </section>

      <Drawer
        open={createOpen}
        onOpenChange={(o) => {
          if (busy) return;
          if (!o) setUploadedNovel(null);
          setCreateOpen(o);
        }}
        title="新建项目"
        description="故事原文决定后续所有章节与分镜，尽量粘贴完整、连贯的文本。"
        width={640}
        scrollHint="下面还有参数"
        footer={
          <>
            <span className="mr-auto text-[11px] text-[var(--fg-4)]">{(uploadedNovel?.chars || form.novel.length).toLocaleString()} 字</span>
            <Button variant="ghost" size="md" disabled={busy} onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button variant="primary" size="md" loading={busy} disabled={!canCreate || busy} onClick={create}>
              <Sparkles size={14} />
              创建并打开
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-7">
          <FormSection index="01" title="故事">
            <Field label="项目名" required>
              <Input
                autoFocus
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="例如：长夜将尽"
              />
            </Field>
            <Field
              label="剧本"
              hint={form.scriptMode === 'auto'
                ? 'Agent 会先从小说写剧本，再按剧本拆分镜；创建后也可在章节「剧本」里修改。'
                : '剧本模式只创建 1 个章节：整段剧本就是该章内容，不再按小说拆章。'}
            >
              <div className="flex flex-wrap gap-1.5">
                <StyleChip active={form.scriptMode === 'auto'} onClick={() => setForm({ ...form, scriptMode: 'auto' })}>
                  自动生成剧本
                </StyleChip>
                <StyleChip active={form.scriptMode === 'own'} onClick={() => setForm({ ...form, scriptMode: 'own' })}>
                  我已有剧本
                </StyleChip>
              </div>
            </Field>
            <Field
              label={form.scriptMode === 'own' ? '剧本内容' : '小说原文 / 故事描述'}
              required
              hint={form.scriptMode === 'own'
                ? '整段剧本就是一个章节；可直接粘贴，或上传 txt 剧本文件。'
                : '支持粘贴整本小说或一句话描述；上传 txt 会按「第X章」一级标题拆章，无标题时按约 6000 字按段落累计拆章。'}
              action={
                <>
                  <Button size="xs" variant="ghost" loading={novelBusy} onClick={() => novelFileRef.current?.click()}>
                    <Upload size={12} />
                    上传 txt
                  </Button>
                  <input
                    ref={novelFileRef}
                    type="file"
                    accept=".txt,text/plain"
                    className="hidden"
                    onChange={pickNovelFile}
                  />
                </>
              }
            >
              {uploadedNovel ? (
                // 上传成功后不再显示输入框：只展示文件信息与「更换 / 取消」，取消即回到手动粘贴
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] bg-white/[0.03] px-3.5 py-3">
                  <Upload size={14} className="shrink-0 text-[var(--accent)]" />
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate text-[13px] text-[var(--fg)]">{uploadedNovel.name}</p>
                    <p className="m-0 mt-0.5 text-[11.5px] text-[var(--fg-3)]">
                      {uploadedNovel.chars.toLocaleString()} 字
                      {form.scriptMode === 'own' ? '' : ' · 将拆分为 ' + uploadedNovel.chapterCount + ' 章'}
                      {' · 取消后可手动粘贴'}
                    </p>
                  </div>
                  <Button size="xs" variant="ghost" onClick={() => novelFileRef.current?.click()} disabled={novelBusy}>
                    更换
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setUploadedNovel(null)} disabled={novelBusy}>
                    取消
                  </Button>
                </div>
              ) : (
                <Textarea
                  rows={10}
                  value={form.novel}
                  onChange={(e) => setForm({ ...form, novel: e.target.value })}
                  placeholder={form.scriptMode === 'own' ? '粘贴现成剧本…' : '粘贴小说原文，或写一句话描述你想拍的故事…'}
                  className="min-h-[190px]"
                />
              )}
            </Field>
            <p className="m-0 text-[10.5px] leading-relaxed text-[var(--fg-4)]">
            </p>
          </FormSection>

          <div className="hairline" />

          <FormSection index="02" title="画面风格" description="可留空，由 Agent 根据故事推断">
            <StylePicker value={form.style} onChange={(style) => setForm({ ...form, style })} />
            {form.style === STYLE_CUSTOM ? (
              <Input
                value={form.customStyle}
                onChange={(e) => setForm({ ...form, customStyle: e.target.value })}
                placeholder="描述自定义风格，例如：水墨写意、低饱和胶片颗粒"
              />
            ) : null}
          </FormSection>

          <div className="hairline" />

          <FormSection index="03" title="视频参数" description="项目内所有分镜默认继承，可随时在项目设置里修改">
            <div className="grid grid-cols-2 gap-3">
              <Field label="分辨率">
                <Select
                  value={form.res}
                  onChange={(v) => setForm({ ...form, res: v })}
                  items={RESOLUTION_SELECT_ITEMS}
                />
              </Field>
              <Field label="宽高比">
                <Select value={form.ratio} onChange={(v) => setForm({ ...form, ratio: v })} items={RATIO_SELECT_ITEMS} />
              </Field>
            </div>
            {form.res === VIDEO_RESOLUTION_CUSTOM ? (
              <div className="grid grid-cols-2 gap-3">
                <Field label="宽度（px）">
                  <Input type="number" min="64" step="32" value={form.cw} onChange={(e) => setForm({ ...form, cw: e.target.value })} placeholder="1024" />
                </Field>
                <Field label="高度（px）">
                  <Input type="number" min="64" step="32" value={form.ch} onChange={(e) => setForm({ ...form, ch: e.target.value })} placeholder="576" />
                </Field>
              </div>
            ) : null}
            <Switch
              checked={form.enableBgm}
              onChange={(v) => setForm({ ...form, enableBgm: v })}
              label="自动生成背景音乐"
              hint="视频阶段生成纯音乐并合成到成片；也可以之后在「背景音乐」页手动处理。"
            />
            <Switch
              checked={form.enableSubtitles}
              onChange={(v) => setForm({ ...form, enableSubtitles: v })}
              label="自动添加字幕"
              hint="按「设置 → 字幕与语音识别」选择的模式烧录到成片。"
            />
          </FormSection>

          <div className="hairline" />

          <FormSection index="04" title="图片参数" description="素材库新建或重新生成的图片使用该档位">
            <Field
              label="图片素材分辨率"
              hint="1K / 2K / 4K，按各素材宽高比自动换算像素（32 的倍数）；后续可在项目设置里修改。"
            >
              <Select
                value={form.imageRes}
                onChange={(v) => setForm({ ...form, imageRes: v })}
                items={IMAGE_RESOLUTION_ITEMS}
              />
            </Field>
          </FormSection>

          {vision ? (
            <>
              <div className="hairline" />
              <FormSection index="05" title="参考图片" description="可先跳过，进入项目后再补">
                <ReferencePicker projectId="" items={refs} onChange={setRefs} allowAdd />
              </FormSection>
            </>
          ) : null}
        </div>
      </Drawer>
    </div>
  );
}

function Stat({ icon: Icon, label, value, tone }) {
  return (
    <div className="panel flex items-center gap-3 px-3.5 py-3">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--line)] bg-white/[0.03] text-[var(--fg-3)]">
        <Icon size={14} />
      </span>
      <div className="flex min-w-0 flex-col">
        <span className="font-mono text-[17px] leading-tight tracking-tight" style={{ color: tone === 'accent' ? 'var(--accent)' : 'var(--fg)' }}>
          {value}
        </span>
        <span className="truncate text-[10.5px] text-[var(--fg-3)]">{label}</span>
      </div>
    </div>
  );
}

const SKELETON_RATIOS = ['aspect-[3/4]', 'aspect-video', 'aspect-square', 'aspect-[4/5]'];

function CardSkeletons({ count = 6, masonry = false }) {
  if (masonry) {
    // 瀑布流骨架：不同宽高比错落排布，贴近加载完成后的真实布局
    return (
      <div className="columns-1 gap-4 sm:columns-2 lg:columns-3 xl:columns-4 [&>*]:mb-4 [&>*]:break-inside-avoid">
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="panel overflow-hidden">
            <Skeleton className={clsx('rounded-none', SKELETON_RATIOS[i % SKELETON_RATIOS.length])} />
            <div className="flex flex-col gap-2 p-3.5">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(250px,1fr))]">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="panel overflow-hidden">
          <Skeleton className="aspect-video rounded-none" />
          <div className="flex flex-col gap-2 p-3.5">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ProjectCard({ project: p, showType, onOpen, onDelete, masonry = false }) {
  // 瀑布流模式：海报按原图宽高比撑开卡片（加载后测量），未加载前先用 16:9 占位
  const [posterRatio, setPosterRatio] = useState(null);
  return (
    <article className="panel panel-hover group relative overflow-hidden">
      <button type="button" onClick={() => onOpen(p)} className="block w-full text-left">
        <div
          className="media-hover relative overflow-hidden bg-black/40"
          style={masonry && posterRatio ? { aspectRatio: String(posterRatio) } : undefined}
        >
          {p.poster ? (
            <img
              src={fileUrl(p.id, p.poster)}
              alt={p.name}
              loading="lazy"
              className="h-full w-full object-cover"
              onLoad={(e) => {
                if (masonry && e.currentTarget.naturalWidth) {
                  setPosterRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight);
                }
              }}
            />
          ) : (
            <div className="flex aspect-video h-full w-full flex-col items-center justify-center gap-2 bg-[radial-gradient(120%_120%_at_30%_0%,rgba(255,255,255,.05),transparent_60%)] text-[var(--fg-4)]">
              <Clapperboard size={22} />
              <span className="text-[10.5px]">尚无预览</span>
            </div>
          )}
          <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(0,0,0,.25)_0%,transparent_35%,rgba(0,0,0,.55)_100%)] opacity-80" />
          <div className="absolute left-3 top-3">
            <StatusPill status={p.status}>{STATUS_TEXT[p.status] || p.status || '空闲'}</StatusPill>
          </div>
          <span className="absolute bottom-3 right-3 flex translate-y-1 items-center gap-1 rounded-lg border border-white/10 bg-black/45 px-2 py-1 text-[10.5px] text-white/85 opacity-0 backdrop-blur transition-all duration-200 group-hover:translate-y-0 group-hover:opacity-100">
            打开项目 <ArrowUpRight size={11} />
          </span>
        </div>
        <div className="flex flex-col gap-2 p-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[14px] font-medium text-[var(--fg)]">{p.name}</span>
            {showType ? (
              <Badge className="shrink-0">{PROJECT_TYPE_LABEL[p.type] || p.type || 'Agent无限创作'}</Badge>
            ) : null}
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2.5 text-[11.5px] text-[var(--fg-3)]">
              <MetaItem icon={Layers}>{p.assetCount ?? 0}</MetaItem>
              <MetaItem icon={Clapperboard}>{p.shotCount ?? 0}</MetaItem>
            </span>
            <span className="shrink-0 text-[11px] text-[var(--fg-4)]">{fmtRelative(p.updatedAt)}</span>
          </div>
        </div>
      </button>
      {onDelete ? (
        <button
          type="button"
          aria-label={'删除项目 ' + p.name}
          onClick={() => onDelete(p)}
          className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-black/55 text-white/70 opacity-0 backdrop-blur transition-all duration-200 hover:border-[color-mix(in_srgb,var(--danger)_45%,transparent)] hover:text-[var(--danger)] group-hover:opacity-100"
        >
          <Trash2 size={13} />
        </button>
      ) : null}
    </article>
  );
}

function ProjectGrid({ projects, showType, onOpen, onDelete }) {
  // 与作品集一致的行序瀑布流：海报按原图宽高比错落展示
  return (
    <MasonryGrid
      items={projects}
      getKey={(p) => p.id}
      renderItem={(p) => (
        <ProjectCard project={p} showType={showType} onOpen={onOpen} onDelete={onDelete} masonry />
      )}
    />
  );
}
