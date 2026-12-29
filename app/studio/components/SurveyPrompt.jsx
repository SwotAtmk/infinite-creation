import { useEffect, useState } from 'react';
import { ClipboardList, ExternalLink, Github, Star } from 'lucide-react';
import { Modal } from './overlays.jsx';
import { Button } from './ui.jsx';
import { SURVEY_TITLE, SURVEY_URL } from '../lib/survey.js';

// 问卷提示：首次使用满 7 天后，每次服务启动自动弹出一次；
// 同一启动内关闭/刷新不再重复打扰（记录只写在 sessionStorage，不做永久屏蔽）。
const DISMISSED_KEY = 'ic.survey.dismissedLaunch';
// 点击「去填写」后，7 天内不再弹窗
const SNOOZE_KEY = 'ic.survey.snoozeUntil';
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
// 项目 GitHub 地址
const GITHUB_URL = 'https://github.com/SwotAtmk/infinite-creation';
// 首次使用满 7 天才开始触发问卷
const SURVEY_DELAY_MS = 7 * 24 * 60 * 60 * 1000;

function readSession(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key, value) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* 隐私模式等无法写入时忽略 */
  }
}

function readLocal(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 隐私模式等无法写入时忽略 */
  }
}

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { hour12: false });
}

export default function SurveyPrompt({ launch }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!launch) return;
    const firstUsed = new Date(launch.firstLaunchAt).getTime();
    if (!Number.isFinite(firstUsed)) return;
    if (Date.now() - firstUsed < SURVEY_DELAY_MS) return;
    const snoozeUntil = Number(readLocal(SNOOZE_KEY));
    if (Number.isFinite(snoozeUntil) && Date.now() < snoozeUntil) return;
    if (readSession(DISMISSED_KEY) === launch.lastLaunchAt) return;
    setOpen(true);
  }, [launch]);

  const dismiss = () => {
    if (launch?.lastLaunchAt) writeSession(DISMISSED_KEY, launch.lastLaunchAt);
    setOpen(false);
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (!o) dismiss();
      }}
      title="infinite-creation 使用问卷"
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={dismiss}>
            稍后再填
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              window.open(SURVEY_URL, '_blank', 'noopener,noreferrer');
              writeLocal(SNOOZE_KEY, String(Date.now() + SNOOZE_MS));
              dismiss();
            }}
          >
            <ExternalLink size={14} />
            去填写
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px] leading-relaxed text-[var(--fg-2)]">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--line)] bg-white/[0.04] text-[var(--accent)]">
            <ClipboardList size={17} />
          </span>
          <div className="min-w-0">
            <p className="m-0 font-medium text-[var(--fg)]">{SURVEY_TITLE}</p>
            <p className="m-0 mt-1 text-[12px] text-[var(--fg-3)]">
              欢迎花一两分钟填写问卷，帮助我们了解你的需求并改进体验。服务每次启动后会提示一次，关闭后本次使用不再打扰，填写后 7 天内不再提示。
            </p>
          </div>
        </div>

        <ul className="m-0 list-disc rounded-xl border border-[var(--line)] bg-white/[0.025] py-2.5 pl-8 pr-3 text-[12.5px] text-[var(--fg-2)]">
          <li>你希望新增的创作能力与工作流</li>
          <li>使用中遇到的问题与不方便的地方</li>
          <li>对界面交互、生成效果的反馈建议</li>
        </ul>

        <div className="flex items-center gap-3 rounded-xl border border-[var(--line)] bg-white/[0.025] px-3 py-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--line)] bg-white/[0.04] text-[var(--accent)]">
            <Github size={16} />
          </span>
          <p className="m-0 min-w-0 flex-1 text-[12px] leading-relaxed text-[var(--fg-2)]">
            如果觉得 infinite-creation 不错，欢迎去 GitHub 点一颗小星星 🌟
          </p>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-8 shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--line)] bg-white/[0.04] px-3 text-[12.5px] font-medium text-[var(--fg)] no-underline transition-all duration-150 hover:border-[var(--line-strong)] hover:bg-white/[0.07] active:bg-white/[0.05]"
          >
            <Star size={13} />
            去点 Star
          </a>
        </div>
      </div>
    </Modal>
  );
}
