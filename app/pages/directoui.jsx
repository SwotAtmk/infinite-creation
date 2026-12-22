'use client';
// 3D导演台的轻量 UI 适配层：提供与原 HeroUI 相同的组件 props 约定，
// 内部用 Studio 风格的纯 Tailwind 实现，不引入 @heroui/react。
// 注意：SelectItem / Tab 必须显式传 id（React 会剥离 key）。
import { Children, createContext, useContext, useEffect } from 'react';
import clsx from 'clsx';
import { Loader2 } from 'lucide-react';
import { Select as StudioSelect } from '../studio/components/ui.jsx';

// ---------------- Button ----------------

const BTN_SIZE = {
  xs: 'h-7 px-2.5 text-[12px] gap-1 rounded-lg',
  sm: 'h-8 px-3 text-[13px] gap-1.5 rounded-lg',
  md: 'h-9 px-3.5 text-[13px] gap-2 rounded-lg',
  lg: 'h-10 px-4 text-[13.5px] gap-2 rounded-xl',
};

function btnClasses(variant = 'solid', color = 'default') {
  if (color === 'primary') {
    return variant === 'solid'
      ? 'text-[var(--accent-ink)] bg-[linear-gradient(180deg,var(--accent-2),var(--accent))] shadow-[inset_0_1px_0_rgba(255,255,255,.35)] hover:brightness-[1.05] active:brightness-95'
      : 'text-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_13%,transparent)] border border-[color-mix(in_srgb,var(--accent)_28%,transparent)] hover:bg-[color-mix(in_srgb,var(--accent)_20%,transparent)]';
  }
  if (color === 'danger') {
    return variant === 'solid'
      ? 'text-white bg-[var(--danger)] hover:brightness-105'
      : 'text-[var(--danger)] bg-[color-mix(in_srgb,var(--danger)_13%,transparent)] border border-[color-mix(in_srgb,var(--danger)_28%,transparent)] hover:bg-[color-mix(in_srgb,var(--danger)_20%,transparent)]';
  }
  if (variant === 'light') return 'text-[var(--fg-2)] hover:text-[var(--fg)] hover:bg-white/[0.055]';
  if (variant === 'solid') return 'text-[var(--fg)] bg-[var(--panel-3)] border border-[var(--line-strong)] hover:bg-white/[0.08]';
  return 'text-[var(--fg)] bg-white/[0.04] border border-[var(--line)] hover:bg-white/[0.07] hover:border-[var(--line-strong)]';
}

export function Button({
  variant = 'solid', color = 'default', size = 'sm',
  isLoading, isDisabled, disabled, isIconOnly,
  onPress, onClick, className, type = 'button', children, ...rest
}) {
  return (
    <button
      type={type}
      disabled={disabled || isDisabled || isLoading}
      onClick={(e) => { onClick?.(e); onPress?.(e); }}
      className={clsx(
        'relative inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-all duration-150',
        'disabled:cursor-not-allowed disabled:opacity-45 active:scale-[.975] disabled:active:scale-100',
        isIconOnly ? 'h-8 w-8 rounded-lg' : (BTN_SIZE[size] || BTN_SIZE.sm),
        btnClasses(variant, color),
        className,
      )}
      {...rest}
    >
      {isLoading ? <Loader2 size={13} className="animate-spin shrink-0" /> : null}
      {children}
    </button>
  );
}

// ---------------- Input / Textarea ----------------

const inputBase =
  'w-full rounded-lg border border-[var(--line)] bg-white/[0.035] text-[var(--fg)] placeholder:text-[var(--fg-4)] ' +
  'transition-colors duration-150 hover:border-[var(--line-strong)] disabled:opacity-50 ' +
  'focus:border-[color-mix(in_srgb,var(--accent)_55%,transparent)] focus:outline-none';

export function Input({ size, className, ...rest }) {
  return (
    <input
      {...rest}
      className={clsx(
        inputBase,
        size === 'xs' ? 'h-7 px-2 text-[12px]' : size === 'sm' ? 'h-8 px-2.5 text-[12.5px]' : 'h-9 px-3 text-[13px]',
        className,
      )}
    />
  );
}

export function Textarea({ className, rows = 4, ...rest }) {
  return <textarea rows={rows} {...rest} className={clsx(inputBase, 'resize-y px-3 py-2 leading-relaxed', className)} />;
}

// ---------------- Select / SelectItem ----------------

// 原 HeroUI 用法：<Select selectedKey onSelectionChange>…<SelectItem key id>label</SelectItem>…</Select>
// 适配为 Studio 的 Radix Select；SelectItem 的 label 取 children，值取显式 id。
export function Select({
  selectedKey, selectedKeys, onSelectionChange,
  size = 'md', className, placeholder = '请选择', disabled, isDisabled, children,
}) {
  const items = Children.toArray(children)
    .filter((c) => c && c.props)
    .map((c) => ({ value: c.props.id != null ? String(c.props.id) : '', label: c.props.children }));
  const value = Array.isArray(selectedKeys) && selectedKeys.length
    ? String(selectedKeys[0])
    : (selectedKey != null ? String(selectedKey) : '');
  return (
    <StudioSelect
      value={value}
      onChange={(v) => onSelectionChange?.(v)}
      items={items}
      placeholder={placeholder}
      disabled={disabled || isDisabled}
      className={className}
      size={size}
    />
  );
}

export function SelectItem() { return null; }

// ---------------- Slider ----------------

export function Slider({ selectedValue, value, min = 0, max = 100, step = 1, onChange, disabled, isDisabled, className, ...rest }) {
  const v = Number(selectedValue ?? value ?? min);
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={v}
      disabled={disabled || isDisabled}
      onChange={(e) => onChange?.(Number(e.target.value))}
      className={clsx('w-full cursor-pointer accent-[var(--accent)]', className)}
      {...rest}
    />
  );
}

// ---------------- Tabs / Tab ----------------

export function Tabs({ selectedKey, onSelectionChange, className, children }) {
  const tabs = Children.toArray(children).filter((c) => c && c.props);
  return (
    <div className={clsx('flex items-center gap-0.5 flex-wrap', className)}>
      {tabs.map((t) => {
        const id = String(t.props.id ?? '');
        const active = id === String(selectedKey);
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSelectionChange?.(id)}
            className={clsx(
              'whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors',
              active
                ? 'text-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_12%,transparent)]'
                : 'text-[var(--fg-3)] hover:text-[var(--fg)] hover:bg-white/[0.05]',
            )}
          >
            {t.props.title}
          </button>
        );
      })}
    </div>
  );
}

export function Tab() { return null; }

// ---------------- Chip ----------------

export function Chip({ color = 'default', onClick, className, children, ...rest }) {
  const active = color === 'primary';
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        'inline-flex select-none items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors',
        active
          ? 'text-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] border border-[color-mix(in_srgb,var(--accent)_30%,transparent)]'
          : 'text-[var(--fg-2)] bg-white/[0.05] border border-[var(--line)] hover:bg-white/[0.09]',
        onClick ? 'cursor-pointer' : 'cursor-default',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

// ---------------- Modal 系列 ----------------

const ModalCtx = createContext({ open: false, onClose: () => {} });

export function Modal({ isOpen, onClose, children }) {
  return <ModalCtx.Provider value={{ open: !!isOpen, onClose }}>{children}</ModalCtx.Provider>;
}

export function ModalContent({ className, children }) {
  const { open, onClose } = useContext(ModalCtx);
  useEffect(() => {
    if (!open) return undefined;
    const h = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[260] flex items-center justify-center p-6"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" />
      <div
        className={clsx(
          'relative z-[1] flex max-h-[85vh] w-[min(92vw,34rem)] flex-col overflow-hidden rounded-2xl border border-[var(--line-strong)] bg-[var(--panel-2)] shadow-[0_24px_60px_-20px_rgba(0,0,0,.95)]',
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function ModalHeader({ className, children }) {
  const { onClose } = useContext(ModalCtx);
  return (
    <div className={clsx('flex shrink-0 items-center justify-between gap-2 border-b border-[var(--line)] px-5 py-3 text-[14px] font-semibold text-[var(--fg)]', className)}>
      <div className="min-w-0 flex-1">{children}</div>
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        className="shrink-0 rounded p-1 text-[var(--fg-3)] transition-colors hover:text-[var(--fg)]"
      >
        ✕
      </button>
    </div>
  );
}

export function ModalBody({ className, children }) {
  return (
    <div className={clsx('min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[13px] text-[var(--fg-2)]', className)}>
      {children}
    </div>
  );
}

export function ModalFooter({ className, children }) {
  return (
    <div className={clsx('flex shrink-0 items-center justify-end gap-2 border-t border-[var(--line)] px-5 py-3', className)}>
      {children}
    </div>
  );
}
