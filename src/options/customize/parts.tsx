// The Customize page's building blocks: the pill tabs, the segmented switch, the item card with its letter tile, the
// section header with "Show all", menus, and the dialog frame. Item names and descriptions come from outside (files,
// registries, servers) and are only ever rendered as text.
import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRightIcon, CheckIcon, CloseIcon, PlusIcon, SpinnerIcon } from '@src/ui/icons';
import { t } from '@src/ui/i18n';

export function Pills<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Array<{ id: T; label: string }>;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex items-center gap-1">
      {options.map(o => (
        <button
          key={o.id}
          type="button"
          role="tab"
          aria-selected={o.id === value}
          onClick={() => onChange(o.id)}
          className={`rounded-lg px-3 py-1.5 text-[14px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent ${o.id === value ? 'bg-nb-surface font-medium text-nb-fg' : 'text-nb-fg/80 hover:bg-nb-surface/60 hover:text-nb-fg'}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Array<{ id: T; label: string }>;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex items-center rounded-lg border border-nb-border bg-nb-bg/60 p-0.5">
      {options.map(o => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          onClick={() => onChange(o.id)}
          className={`rounded-md px-3 py-1 text-[14px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent ${o.id === value ? 'border border-nb-border bg-nb-surface text-nb-fg shadow-sm' : 'border border-transparent text-nb-fg/75 hover:text-nb-fg'}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const TILE_TONES = [
  'bg-[#E9E3D7] text-[#6B5B3E] dark:bg-[#3A352C] dark:text-[#E3D3B4]',
  'bg-[#E3E8DF] text-[#48603F] dark:bg-[#2F3A2C] dark:text-[#C6DDB9]',
  'bg-[#E8E0DC] text-[#7A4B3A] dark:bg-[#3D2F2A] dark:text-[#E8C2B2]',
  'bg-[#DFE4EA] text-[#3F5468] dark:bg-[#2B333C] dark:text-[#BFD0E2]',
  'bg-[#E7E1EA] text-[#5E4A6B] dark:bg-[#352D3B] dark:text-[#D6C4E3]',
];

function hash(text: string): number {
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h);
}

/** The square at the start of a card: an icon for skills, or the first letter of the name in a calm tone. */
export function Tile({ name, icon }: { name: string; icon?: ReactNode }) {
  if (icon)
    return (
      <span className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-nb-border bg-nb-canvas text-nb-fg/80">
        {icon}
      </span>
    );
  return (
    <span
      aria-hidden
      className={`flex size-12 shrink-0 items-center justify-center rounded-xl font-serif text-xl ${TILE_TONES[hash(name) % TILE_TONES.length]}`}>
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

export type CardAction =
  | { kind: 'add'; onAdd: () => void; busy?: boolean }
  | { kind: 'added' }
  | { kind: 'switch'; checked: boolean; onChange: (v: boolean) => void }
  | { kind: 'button'; label: string; onClick: () => void; busy?: boolean }
  | { kind: 'none' };

/** An item card: tile, name, two lines of description, a source line, and the action at the top right. */
export function ItemCard({
  name,
  description,
  meta,
  badges,
  tile,
  action,
  onOpen,
}: {
  name: string;
  description: string;
  meta?: ReactNode;
  badges?: ReactNode;
  tile: ReactNode;
  action: CardAction;
  onOpen?: () => void;
}) {
  return (
    <div className="group relative flex gap-3.5 rounded-2xl border border-nb-border/70 bg-nb-bg p-3.5 transition-colors hover:border-nb-border hover:bg-nb-surface/40">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={name}
          className="absolute inset-0 rounded-2xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent"
        />
      ) : null}
      {tile}
      <div className={`pointer-events-none min-w-0 flex-1 ${action.kind === 'button' ? 'pr-24' : 'pr-10'}`}>
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[15px] font-semibold text-nb-fg">{name}</span>
          {badges}
        </div>
        <p className="mt-0.5 line-clamp-2 text-[13.5px] leading-snug text-nb-fg/75">{description || ' '}</p>
        {meta ? <p className="mt-1 truncate text-[13px] text-nb-muted">{meta}</p> : null}
      </div>
      <div className="absolute right-3.5 top-3.5">
        <Action action={action} name={name} />
      </div>
    </div>
  );
}

function Action({ action, name }: { action: CardAction; name: string }) {
  if (action.kind === 'none') return null;
  if (action.kind === 'added')
    return (
      <span
        title={t('customize.added')}
        className="flex size-8 items-center justify-center rounded-lg bg-emerald-600/15 text-emerald-700 dark:text-emerald-400">
        <CheckIcon size={16} />
        <span className="sr-only">{t('customize.added')}</span>
      </span>
    );
  if (action.kind === 'button')
    return (
      <button
        type="button"
        onClick={action.onClick}
        disabled={action.busy}
        className="relative flex h-8 items-center gap-1.5 rounded-lg bg-nb-accent px-3 text-[13px] font-medium text-white shadow-sm transition-colors hover:bg-nb-accent-strong disabled:opacity-70">
        {action.busy ? <SpinnerIcon size={14} className="motion-safe:animate-spin" /> : null}
        {action.label}
      </button>
    );
  if (action.kind === 'add')
    return (
      <button
        type="button"
        onClick={action.onAdd}
        disabled={action.busy}
        aria-label={t('customize.addNamed', { name })}
        className="relative flex size-8 items-center justify-center rounded-lg bg-nb-surface text-nb-fg transition-colors hover:bg-nb-border disabled:opacity-60">
        {action.busy ? <SpinnerIcon size={15} className="motion-safe:animate-spin" /> : <PlusIcon size={16} />}
      </button>
    );
  return (
    <button
      type="button"
      role="switch"
      aria-checked={action.checked}
      aria-label={t('customize.enableNamed', { name })}
      onClick={() => action.onChange(!action.checked)}
      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nb-accent ${action.checked ? 'bg-nb-accent' : 'bg-nb-border'}`}>
      <span
        className={`inline-block size-4 rounded-full bg-white shadow-sm transition-transform ${action.checked ? 'translate-x-[18px]' : 'translate-x-0.5'}`}
      />
    </button>
  );
}

export function Grid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{children}</div>;
}

export function SectionHeader({
  title,
  count,
  onShowAll,
  showingAll,
}: {
  title: string;
  count?: number;
  onShowAll?: () => void;
  showingAll?: boolean;
}) {
  return (
    <div className="mb-3 mt-8 flex items-center gap-2 first:mt-2">
      <h3 className="text-[15px] font-semibold text-nb-fg">{title}</h3>
      {count !== undefined ? (
        <span className="rounded-md bg-nb-surface px-1.5 py-0.5 text-xs tabular-nums text-nb-muted">{count}</span>
      ) : null}
      <span className="flex-1" />
      {onShowAll ? (
        <button
          type="button"
          onClick={onShowAll}
          className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[14px] text-nb-fg hover:bg-nb-surface">
          {showingAll ? t('customize.showLess') : t('customize.showAll')}
          {showingAll ? null : <ArrowRightIcon size={16} />}
        </button>
      ) : null}
    </div>
  );
}

/** A button that opens a small menu below it; the menu closes on a choice, Escape or a click outside. */
export function MenuButton({
  label,
  button,
  items,
  align = 'right',
  className,
}: {
  label: string;
  button: ReactNode;
  items: Array<{ id: string; label: string; checked?: boolean; onSelect: () => void; separator?: boolean }>;
  align?: 'left' | 'right';
  className: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={className}
        onClick={() => setOpen(o => !o)}>
        {button}
      </button>
      {open ? (
        <div
          role="menu"
          className={`absolute top-full z-20 mt-1.5 flex min-w-52 flex-col rounded-xl border border-nb-border bg-nb-bg p-1 text-[14px] shadow-pop ${align === 'right' ? 'right-0' : 'left-0'}`}>
          {items.map(item => (
            <div key={item.id}>
              {item.separator ? <div className="my-1 border-t border-nb-border" /> : null}
              <button
                type="button"
                role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
                aria-checked={item.checked}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left hover:bg-nb-surface focus-visible:bg-nb-surface focus-visible:outline-none"
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}>
                <span className="flex-1">{item.label}</span>
                {item.checked ? <CheckIcon size={14} /> : null}
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function Sheet({
  open,
  onClose,
  title,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={o => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/45" />
        <Dialog.Content
          aria-describedby={undefined}
          className={`fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-2rem)] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-2xl border border-nb-border bg-nb-bg p-5 shadow-pop focus:outline-none sm:p-6 ${wide ? 'max-w-2xl' : 'max-w-lg'}`}>
          <div className="flex items-start gap-3">
            <Dialog.Title className="min-w-0 flex-1 font-serif text-[22px] font-normal leading-tight">
              {title}
            </Dialog.Title>
            <Dialog.Close
              className="flex size-8 shrink-0 items-center justify-center rounded-lg text-nb-muted hover:bg-nb-surface hover:text-nb-fg"
              aria-label={t('common.close')}>
              <CloseIcon size={18} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Empty({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-nb-border px-6 py-12 text-center">
      <p className="font-serif text-xl">{title}</p>
      <p className="max-w-md text-[14px] text-nb-muted">{body}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function Loading({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2 py-6 text-[14px] text-nb-muted">
      <SpinnerIcon size={15} className="motion-safe:animate-spin" />
      {text}
    </p>
  );
}

/** Matches a search against several fields, every word anywhere. */
export function matches(search: string, ...fields: Array<string | undefined>): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fields.join(' ').toLowerCase();
  return words.every(w => hay.includes(w));
}

export const textArea =
  'min-h-28 w-full rounded-lg border border-nb-border bg-nb-bg px-2.5 py-2 font-mono text-[12.5px] focus:border-nb-accent focus:outline-none focus:ring-2 focus:ring-nb-accent/25';

/** "Name: value" lines into a map. */
export function parsePairs(text: string, sep = ':'): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(sep);
    if (i <= 0) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** Splits a command line into words, keeping quoted parts together. */
export function splitArgs(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
}
