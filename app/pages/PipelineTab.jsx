'use client';
import { useEffect, useState, useCallback, useRef } from 'react';
import { Card, CardBody, Button, Select, SelectItem, Checkbox, Chip } from '@heroui/react';
import { api } from '../api-client.js';
import { useToast } from '../toast';
import { SKILL_PIPELINE_NODES, defaultSkillPipeline } from '../../lib/shared/index.js';

// 经典界面的「流水线编排」编辑器：与 Studio 的 SkillPipelinePanel 读写同一份
// cfg.skillPipeline（单一事实来源在 lib/shared 的 SKILL_PIPELINE_NODES），
// 后端提示词生成（agent-loop.js renderPipelineSkillMap）只认这份配置。
export default function PipelineTab({ cfg, setCfg, setSavedCfg }) {
  const toast = useToast();
  const [skills, setSkills] = useState([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef(null);

  const load = useCallback(() => {
    api.get('/api/skills')
      .then(setSkills)
      .catch((e) => toast.error(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  const nodes = (cfg && cfg.skillPipeline && cfg.skillPipeline.nodes) || {};
  const totalSkills = SKILL_PIPELINE_NODES.reduce(
    (n, meta) => n + (Array.isArray(nodes[meta.id] && nodes[meta.id].skills) ? nodes[meta.id].skills.length : 0),
    0,
  );

  function setNode(id, patch) {
    setCfg((c) => ({
      ...c,
      skillPipeline: {
        ...(c.skillPipeline || {}),
        nodes: {
          ...((c.skillPipeline || {}).nodes || {}),
          [id]: { ...((c.skillPipeline || {}).nodes || {})[id], ...patch },
        },
      },
    }));
  }

  function addSkill(id, name) {
    if (!name) return;
    const cur = Array.isArray(nodes[id] && nodes[id].skills) ? nodes[id].skills : [];
    if (cur.includes(name)) return;
    setNode(id, { skills: [...cur, name] });
  }

  function removeSkill(id, index) {
    const cur = Array.isArray(nodes[id] && nodes[id].skills) ? nodes[id].skills : [];
    setNode(id, { skills: cur.filter((_, i) => i !== index) });
  }

  function resetDefaults() {
    setCfg((c) => ({ ...c, skillPipeline: defaultSkillPipeline() }));
    toast.success('已恢复系统默认预设，保存后生效');
  }

  function resetThisNode(meta) {
    setNode(meta.id, { skills: [...meta.defaultSkills], fallback: true });
    toast.success('已恢复「' + meta.label + '」默认技能，保存后生效');
  }

  async function handleExport() {
    setExporting(true);
    try {
      const res = await fetch('/api/pipeline/export');
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || 'HTTP ' + res.status);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'pipeline-config.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success('已导出流水线配置包');
    } catch (e) {
      toast.error('导出失败：' + e.message);
    } finally {
      setExporting(false);
    }
  }

  async function handleImport(file) {
    if (!file) return;
    setImporting(true);
    try {
      const buf = await file.arrayBuffer();
      const res = await fetch('/api/pipeline/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip', 'X-Filename': encodeURIComponent(file.name) },
        body: buf,
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      const sp = j.skillPipeline || (cfg && cfg.skillPipeline);
      setCfg((c) => ({ ...c, skillPipeline: sp }));
      if (setSavedCfg) setSavedCfg((c) => ({ ...c, skillPipeline: sp }));
      const names = (j.installed || []).map((s) => s.name).join('、');
      toast.success('已导入流水线配置' + (names ? '，技能：' + names : ''));
      if ((j.missing || []).length) {
        toast.warn ? toast.warn('以下技能本机缺失（该环节会自动匹配其它技能）：' + j.missing.join('、')) : null;
      }
      load();
    } catch (e) {
      toast.error('导入失败：' + e.message);
    } finally {
      setImporting(false);
    }
  }

  return (
    <Card shadow="none" className="border border-default-200">
      <CardBody className="gap-3">
        <div className="row justify-between">
          <div>
            <h2 className="m-0">流水线技能编排<span className="muted">（{SKILL_PIPELINE_NODES.length} 个环节 · 已编排 {totalSkills} 个技能）</span></h2>
            <p className="muted" style={{ marginTop: 4 }}>
              每个环节指定生成时优先加载的技能（完整型技能排前面）；技能缺失或不适配时，是否允许自动匹配其它技能由右侧开关决定。
              保存后，Agent 的「技能→任务映射」只认这份配置（优先级高于技能目录）。
            </p>
          </div>
          <div className="row">
            <Button size="sm" variant="flat" isDisabled={exporting} onPress={handleExport}>{exporting ? '导出中…' : '导出配置'}</Button>
            <Button size="sm" variant="flat" isDisabled={importing} onPress={() => fileRef.current && fileRef.current.click()}>{importing ? '导入中…' : '导入配置'}</Button>
            <Button size="sm" variant="flat" onPress={resetDefaults}>恢复默认</Button>
          </div>
        </div>

        {loading ? (
          <p className="muted">加载技能清单…</p>
        ) : (
          <div className="flex flex-col gap-3">
            {SKILL_PIPELINE_NODES.map((meta) => {
              const node = nodes[meta.id] || {};
              const list = Array.isArray(node.skills) ? node.skills : [];
              const fallback = node.fallback !== false;
              const used = new Set(list);
              const addOptions = skills
                .filter((s) => !used.has(s.name))
                .map((s) => ({ value: s.name, label: s.name + (s.description ? ' · ' + String(s.description).slice(0, 30) : '') }));
              return (
                <div key={meta.id} className="border border-default-100 rounded-lg p-3">
                  <div className="row justify-between" style={{ gap: 8, alignItems: 'center' }}>
                    <div>
                      <b>{meta.label}</b> <Chip size="sm" variant="flat">{meta.desc}</Chip>
                    </div>
                    <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                      <Checkbox isSelected={fallback} onValueChange={(v) => setNode(meta.id, { fallback: v })}>
                        缺失自动匹配
                      </Checkbox>
                      <Button size="sm" variant="flat" onPress={() => resetThisNode(meta)}>本环节默认</Button>
                    </div>
                  </div>
                  <div className="row mt-2" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    {list.length === 0 && <span className="muted">未指定技能（将按技能目录自动匹配）</span>}
                    {list.map((name, i) => (
                      <Chip key={name + i} size="sm" variant="flat" closeButton onClose={() => removeSkill(meta.id, i)}>
                        {name}
                      </Chip>
                    ))}
                    <Select
                      size="sm"
                      className="w-56"
                      aria-label={'添加技能到「' + meta.label + '」'}
                      selectedKeys={[]}
                      onSelectionChange={(keys) => {
                        const k = Array.isArray(keys) ? keys[0] : keys;
                        if (k) addSkill(meta.id, String(k));
                      }}
                      placeholder="+ 添加技能"
                    >
                      {addOptions.map((o) => (
                        <SelectItem key={o.value}>{o.label}</SelectItem>
                      ))}
                      {addOptions.length === 0 && <SelectItem key="__none__" isDisabled>（无可添加技能）</SelectItem>}
                    </Select>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          accept=".zip,application/zip,application/x-zip-compressed"
          style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files && e.target.files[0]; if (f) handleImport(f); e.target.value = ''; }}
        />
        <p className="muted" style={{ marginTop: 8 }}>
          技能顺序即优先级：完整型技能（如剧本套装、分镜套装）排在通用技能之前；「总流水线」环节的第一个可用技能决定本次会话的主工作模式。
        </p>
      </CardBody>
    </Card>
  );
}
