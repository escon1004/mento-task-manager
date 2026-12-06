import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import type { Label, Role, TaskStatus, User } from '../../api/types';
import { Icon, type IconName } from './Icon';
import './ui.css';

export { Icon };

/* ---------- Button ---------- */
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'icon' | 'dark-icon';
export function Button({
  variant = 'primary',
  icon,
  className = '',
  children,
  ...rest
}: { variant?: ButtonVariant; icon?: IconName } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`btn btn-${variant} ${className}`} {...rest}>
      {icon && <Icon name={icon} size={variant === 'icon' || variant === 'dark-icon' ? 16 : 14} />}
      {children}
    </button>
  );
}

/* ---------- Avatar ---------- */
const AV = { sm: 24, md: 32, lg: 40, xs: 18 } as const;
export function Avatar({
  user,
  size = 'sm',
  status,
  pending,
  title,
}: {
  user?: Pick<User, 'name' | 'color'>;
  size?: keyof typeof AV | number;
  status?: 'online' | 'offline';
  pending?: boolean;
  title?: string;
}) {
  const px = typeof size === 'number' ? size : AV[size];
  return (
    <span
      className={`avatar ${pending ? 'avatar-pending' : ''}`}
      style={{ width: px, height: px, background: pending ? undefined : user?.color ?? '#9CA3AF' }}
      title={title ?? user?.name}
      aria-label={title ?? user?.name}
    >
      {status && <span className={`avatar-dot ${status}`} />}
    </span>
  );
}

export function AvatarStack({ users, max = 4, size = 22 }: { users: (User | undefined)[]; max?: number; size?: number }) {
  const shown = users.filter(Boolean).slice(0, max) as User[];
  const extra = users.length - shown.length;
  return (
    <span className="avatar-stack">
      {shown.map((u) => (
        <Avatar key={u.id} user={u} size={size} />
      ))}
      {extra > 0 && (
        <span className="avatar avatar-more" style={{ width: size, height: size }}>
          +{extra}
        </span>
      )}
    </span>
  );
}

/* ---------- StatusBadge ---------- */
export const STATUS_LABEL: Record<TaskStatus | 'delayed', string> = {
  todo: '할 일',
  progress: '진행중',
  review: '검토',
  done: '완료',
  delayed: '지연',
};
export function StatusBadge({ status, children, caret, onClick }: { status: TaskStatus | 'delayed' | 'invited' | 'vacation' | 'active'; children?: ReactNode; caret?: boolean; onClick?: () => void }) {
  const map: Record<string, string> = { invited: 'review', vacation: 'todo', active: 'done' };
  const tone = map[status] ?? status;
  const Tag = onClick ? 'button' : 'span';
  return (
    <Tag type={onClick ? 'button' : undefined} className={`badge badge-${tone}`} onClick={onClick}>
      {children ?? STATUS_LABEL[status as TaskStatus]}
      {caret && <span className="caret">▾</span>}
    </Tag>
  );
}

/* ---------- LabelTag ---------- */
export const LABEL_TEXT: Record<Label, string> = { plan: '기획', design: '디자인', front: '프론트', back: '백엔드', qa: 'QA' };
export function LabelTag({ label }: { label: Label }) {
  return <span className={`label-tag lb-${label}`}>{LABEL_TEXT[label]}</span>;
}

/* ---------- ProgressBar ---------- */
export function ProgressBar({ value, tone, color, height = 4, className = '' }: { value: number; tone?: 'delayed' | 'done' | 'default'; color?: string; height?: number; className?: string }) {
  const t = tone ?? (value >= 100 ? 'done' : 'default');
  return (
    <div className={`progress ${className}`} style={{ height }} role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      <div className={`progress-fill pf-${t}`} style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: color }} />
    </div>
  );
}

/* ---------- Card ---------- */
export function Card({ children, className = '', ...rest }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`card ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function Skeleton({ width = '100%', height = 10 }: { width?: number | string; height?: number }) {
  return <span className="skeleton" style={{ width, height }} />;
}

/* ---------- PageTitle ---------- */
export function PageTitle({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="page-title-actions">{actions}</div>}
    </div>
  );
}

/* ---------- Dropdown (generic popover) ---------- */
export function useClickOutside<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [open, onClose]);
  return ref;
}

export function Select<T extends string>({ value, options, onChange, render, className = '', align = 'left' }: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  render?: (label: string, open: boolean) => ReactNode;
  className?: string;
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const ref = useClickOutside<HTMLDivElement>(open, () => setOpen(false));
  const current = options.find((o) => o.value === value)?.label ?? '';
  return (
    <div className={`select ${className}`} ref={ref}>
      <span onClick={() => setOpen((o) => !o)}>
        {render ? render(current, open) : (
          <button type="button" className="chip-btn">
            {current} <span className="caret">▾</span>
          </button>
        )}
      </span>
      {open && (
        <ul className={`select-menu ${align}`} role="listbox">
          {options.map((o) => (
            <li key={o.value}>
              <button
                type="button"
                role="option"
                aria-selected={o.value === value}
                className={o.value === value ? 'selected' : ''}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
              >
                {o.label}
                {o.value === value && <Icon name="check" size={14} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- RoleBadge ---------- */
export const ROLE_LABEL: Record<Role, string> = { admin: '관리자', manager: '매니저', member: '멤버', viewer: '뷰어' };
export const ROLES: Role[] = ['admin', 'manager', 'member', 'viewer'];
export function RoleBadge({ role, onChange, align }: { role: Role; onChange?: (r: Role) => void; align?: 'left' | 'right' }) {
  if (!onChange) return <span className={`role-badge rb-${role}`}>{ROLE_LABEL[role]}</span>;
  return (
    <Select
      value={role}
      align={align}
      options={ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))}
      onChange={onChange}
      render={(label) => (
        <button type="button" className={`role-badge rb-${role} has-caret`} aria-label={`역할 ${label} 변경`}>
          {label} <span className="caret">▾</span>
        </button>
      )}
    />
  );
}

/* ---------- PermissionToggle ---------- */
export function PermissionToggle({ on, locked, changed, onChange, label }: { on: boolean; locked?: boolean; changed?: boolean; onChange?: (v: boolean) => void; label: string }) {
  return (
    <span className={`toggle-wrap ${changed ? 'changed' : ''}`}>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={locked}
        className={`toggle ${on ? 'on' : ''} ${locked ? 'locked' : ''}`}
        onClick={() => onChange?.(!on)}
      >
        <span className="knob" />
      </button>
    </span>
  );
}

/* ---------- TextField ---------- */
export function TextField({ label, error, trailing, className = '', ...rest }: { label?: string; error?: string; trailing?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={`field ${error ? 'has-error' : ''} ${className}`}>
      {label && <span className="field-label">{label}</span>}
      <span className="field-box">
        <input {...rest} aria-invalid={!!error} />
        {trailing}
      </span>
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}

export function SearchInput({ className = '', ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={`search-input ${className}`}>
      <Icon name="search" size={15} />
      <input type="search" {...rest} />
    </label>
  );
}

/* ---------- Segmented ---------- */
export function Segmented<T extends string>({ value, options, onChange, disabled, className = '', ariaLabel }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean; className?: string; ariaLabel?: string }) {
  return (
    <div className={`segmented ${className}`} role="tablist" aria-label={ariaLabel}>
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value} className={o.value === value ? 'active' : ''} disabled={disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ---------- Modal / Sheet ---------- */
export function Overlay({ onClose, children, className = '' }: { onClose: () => void; children: ReactNode; className?: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className={`overlay ${className}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {children}
    </div>
  );
}
