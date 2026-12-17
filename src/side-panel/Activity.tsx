// The activity block: a status line for the run, "Thinking…", "Working…", "Waiting for you…" or "Paused while you have
// control" with the time so far while it works, then "Worked for 12s · 5 steps". While a step runs it is shown open
// under the status line, in the present tense with its target and site ("Clicking «Send» on shop.example") and its own
// time so far. Finished steps fold into a compact timeline, one row per tool call in plain language with how long it
// took, its status, the effect when the page did not react, how a write was allowed, and on expanding, the arguments
// (typed values masked), the receipt and the error hint. Times only count up. Page strings are text nodes only.
import { useEffect, useState } from 'react';
import type { ToolRow } from '@src/ui/protocol';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { activityLine, liveLine, maskArgs } from './activity-label';
import { ChevronIcon, SpinnerIcon } from '@src/ui/icons';

/**
 * What a working run is doing: waiting for the model, running a tool, waiting for the user's answer, or paused while the
 * user holds the tab (Take over).
 */
export type Phase = 'thinking' | 'working' | 'waiting' | 'held';

const PHASES: Record<Phase, MessageKey> = {
  thinking: 'panel.thinking',
  working: 'activity.working',
  waiting: 'activity.waiting',
  held: 'activity.held',
};

const ICONS: Record<ToolRow['status'], string> = { running: '…', done: '✓', failed: '✗', skipped: '–', waiting: '!' };
const TONES: Record<ToolRow['status'], string> = {
  running: 'text-nb-link',
  done: 'text-emerald-600 dark:text-emerald-400',
  failed: 'text-red-600 dark:text-red-400',
  skipped: 'text-nb-muted',
  waiting: 'text-amber-600 dark:text-amber-400',
};
const STATUS: Partial<Record<ToolRow['status'], Parameters<typeof t>[0]>> = {
  running: 'act.running',
  waiting: 'act.waiting',
  skipped: 'act.skipped',
  failed: 'act.failed',
};

/** The phase of a working run from its rows: held by the user, a card waiting for the user, a tool running, else the model. */
export function phaseOf(rows: ToolRow[], waiting: boolean, held = false): Phase {
  if (held) return 'held';
  if (waiting || rows.some(r => r.status === 'waiting')) return 'waiting';
  return rows.some(r => r.status === 'running') ? 'working' : 'thinking';
}

/** "4s", "2m 5s", "1h 3m". */
export function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return t('activity.hours', { h, m });
  if (m) return t('activity.minutes', { m, s });
  return t('activity.seconds', { s });
}

/** A step's time: tenths under ten seconds ("1.4s"), else as `elapsed`. */
export function stepTime(ms: number): string {
  if (ms < 10_000) return t('activity.secondsTenths', { s: (Math.max(0, ms) / 1000).toFixed(1) });
  return elapsed(ms);
}

/** The step running now, if any: the last one running or waiting for the user. */
export function currentStep(rows: ToolRow[]): ToolRow | undefined {
  return rows.findLast(r => r.status === 'running' || r.status === 'waiting');
}

/** The current time, every second while `live`. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return now;
}

/**
 * The models that answered a run's turns, in order of first answer, with their turn counts: "muse-ember-1.1 ×7 ·
 * gemini-3.5-flash-lite ×2". A provider prefix ("meta/") is left out. Empty when no turn recorded its model.
 */
export function modelsLine(models: Array<string | undefined>): string {
  const counts = new Map<string, number>();
  for (const m of models) if (m) counts.set(m, (counts.get(m) ?? 0) + 1);
  return [...counts]
    .map(([m, n]) => {
      const name = m.slice(m.lastIndexOf('/') + 1);
      return n > 1 ? `${name} ×${n}` : name;
    })
    .join(' · ');
}

/**
 * `phase` is set while the run works and `start` is when it began, in ms; `end`, when its last reply came, gives
 * "Worked for" once it has stopped. `models` names the models that answered (`modelsLine`).
 */
export function Activity({
  rows,
  phase,
  start,
  end,
  models,
  statusOnly,
}: {
  rows: ToolRow[];
  phase?: Phase;
  start: number;
  end?: number;
  models?: string;
  /** Only the status line ("Working… 12s", "Worked for 23s · 8 steps"): the steps are shown where they happened. */
  statusOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const now = useNow(!!phase);
  const time = elapsed((phase ? now : (end ?? start)) - start);
  const current = phase ? currentStep(rows) : undefined;
  const finished = current ? rows.filter(r => r !== current) : rows;
  const count = finished.length === 1 ? t('activity.step') : t('activity.steps', { count: finished.length });
  const status = phase ? (
    <>
      {phase === 'held' ? (
        <span aria-hidden className="inline-block size-2 rounded-full bg-amber-500" />
      ) : (
        <SpinnerIcon size={14} className="text-nb-link motion-safe:animate-spin" />
      )}
      <span>{t(PHASES[phase])}</span>
      <span className="tabular-nums opacity-60">{time}</span>
    </>
  ) : (
    <span>{t('activity.worked', { time })}</span>
  );
  if (statusOnly)
    return (
      <div className="flex items-center gap-1.5 py-0.5 text-xs text-nb-muted" data-role="activity">
        {status}
        {finished.length ? <span className="opacity-60">· {count}</span> : null}
        {models ? <span className="truncate opacity-60">· {models}</span> : null}
      </div>
    );
  return (
    <div className="flex flex-col gap-1" data-role="activity">
      {finished.length ? (
        <button
          type="button"
          aria-expanded={open}
          className="flex items-center gap-1.5 self-start rounded-md py-0.5 pr-1 text-left text-nb-muted transition-colors hover:text-nb-fg"
          onClick={() => setOpen(o => !o)}>
          {status}
          <span className="opacity-60">· {count}</span>
          {models ? <span className="truncate opacity-60">· {models}</span> : null}
          <ChevronIcon size={14} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
        </button>
      ) : (
        <div className="flex items-center gap-1.5 py-0.5 text-nb-muted">
          {status}
          {models ? <span className="truncate opacity-60">· {models}</span> : null}
        </div>
      )}
      {open && finished.length ? (
        <ol
          aria-label={count}
          className="relative ml-1.5 flex flex-col gap-0.5 border-l border-nb-border py-0.5 pl-2.5 text-xs">
          {finished.map(row => (
            <Row key={row.toolCallId} row={row} />
          ))}
        </ol>
      ) : null}
      {current ? <LiveStep row={current} now={now} held={phase === 'held'} /> : null}
    </div>
  );
}

/**
 * One batch of steps as Claude Code shows them: a single line that names the first steps and how many more ("Looked at
 * the page, Clicked «Send» +3"), with ✓ when all went through and ✗ when one failed, that opens to every step. The step
 * running now is shown open under it.
 */
export function StepGroup({ rows, live, held }: { rows: ToolRow[]; live?: boolean; held?: boolean }) {
  const [open, setOpen] = useState(false);
  const now = useNow(!!live);
  const current = live ? currentStep(rows) : undefined;
  const finished = current ? rows.filter(r => r !== current) : rows;
  const failed = finished.some(r => r.status === 'failed');
  return (
    <div className="flex flex-col gap-1 text-xs" data-role="steps">
      {finished.length ? (
        <button
          type="button"
          aria-expanded={open}
          className="flex min-w-0 items-center gap-1.5 self-start rounded-md py-0.5 pr-1 text-left text-nb-muted transition-colors hover:text-nb-fg"
          onClick={() => setOpen(o => !o)}>
          <span aria-hidden className={`w-3 shrink-0 text-center font-semibold ${TONES[failed ? 'failed' : 'done']}`}>
            {failed ? ICONS.failed : '●'}
          </span>
          <span className="min-w-0 truncate">{stepsSummary(finished)}</span>
          <ChevronIcon size={12} className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        </button>
      ) : null}
      {open && finished.length ? (
        <ol className="relative ml-1.5 flex flex-col gap-0.5 border-l border-nb-border py-0.5 pl-2.5">
          {finished.map(row => (
            <Row key={row.toolCallId} row={row} />
          ))}
        </ol>
      ) : null}
      {current ? <LiveStep row={current} now={now} held={!!held} /> : null}
    </div>
  );
}

/** "Looked at the page, Clicked «Send» +3": the first two steps in words and how many more. */
export function stepsSummary(rows: ToolRow[]): string {
  const labels = rows.slice(0, 2).map(r => activityLine(r).label);
  const more = rows.length - labels.length;
  return more > 0 ? `${labels.join(', ')} +${more}` : labels.join(', ');
}

/** The step running now: open, in the present tense, with its own time so far. */
function LiveStep({ row, now, held }: { row: ToolRow; now: number; held: boolean }) {
  const waiting = row.status === 'waiting';
  return (
    <div
      data-role="live-step"
      aria-live="polite"
      className="flex items-center gap-2 rounded-xl border border-nb-accent/25 bg-nb-surface px-2.5 py-1.5 text-xs shadow-sm">
      {waiting || held ? (
        <span aria-hidden className="inline-block size-2 shrink-0 rounded-full bg-amber-500" />
      ) : (
        <span aria-hidden className="relative inline-flex size-2 shrink-0">
          <span className="absolute inline-flex size-full rounded-full bg-nb-accent opacity-60 motion-safe:animate-ping" />
          <span className="relative inline-flex size-2 rounded-full bg-nb-accent" />
        </span>
      )}
      <span className="min-w-0 flex-1 break-words font-medium">{liveLine(row)}</span>
      {waiting ? <span className="text-amber-700 dark:text-amber-300">{t('act.waiting')}</span> : null}
      {row.startedAt ? <span className="tabular-nums text-nb-muted">{elapsed(now - row.startedAt)}</span> : null}
    </div>
  );
}

function Row({ row }: { row: ToolRow }) {
  const [open, setOpen] = useState(false);
  const line = activityLine(row);
  const status = STATUS[row.status];
  const result = row.result as { receipt?: unknown; error?: { hint?: string } } | undefined;
  const took = row.startedAt && row.endedAt ? stepTime(row.endedAt - row.startedAt) : null;
  return (
    <li className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        className="flex items-start gap-1.5 rounded-md px-1 py-0.5 text-left hover:bg-nb-surface"
        onClick={() => setOpen(o => !o)}>
        <span aria-hidden className={`w-3 shrink-0 text-center font-semibold ${TONES[row.status]}`}>
          {ICONS[row.status]}
        </span>
        <span className="min-w-0 flex-1 break-words">
          {line.label}
          {[...(status ? [t(status)] : []), ...line.tags].map(tag => (
            <span key={tag} className="ml-1 rounded-full bg-nb-surface px-1.5 text-[10px] text-nb-muted">
              {tag}
            </span>
          ))}
        </span>
        {took ? <span className="shrink-0 text-[10px] tabular-nums text-nb-muted">{took}</span> : null}
      </button>
      {row.thumbnail ? (
        <img
          src={row.thumbnail}
          alt={t('act.thumbnail')}
          className="ml-5 mt-0.5 h-16 w-auto self-start rounded-md border border-nb-border"
        />
      ) : null}
      {line.details.map(d => (
        <span key={d} className="ml-5 text-[11px] text-nb-muted">
          {d}
        </span>
      ))}
      {open ? (
        <div className="ml-5 flex flex-col gap-1 py-1">
          {row.args !== undefined ? <Detail title={t('act.arguments')} value={maskArgs(row.args)} /> : null}
          {result?.receipt ? <Detail title={t('act.result')} value={result.receipt} /> : null}
          {result?.error?.hint ? <Detail title={t('act.hint')} value={result.error.hint} /> : null}
        </div>
      ) : null}
    </li>
  );
}

function Detail({ title, value }: { title: string; value: unknown }) {
  return (
    <div>
      <span className="text-nb-muted">{title}</span>
      <pre className="whitespace-pre-wrap break-words rounded-md bg-nb-surface p-1.5 font-mono text-[11px]">
        {typeof value === 'string' ? value : JSON.stringify(value, null, 1)}
      </pre>
    </div>
  );
}
