// Grounding: a final answer that states a date no source of this run showed gets one turn to check it. The model is
// told the rule in the prompt; this makes it hold in code. Dates are compared as calendar days, whatever their format.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';

// Not \b at the end: an API timestamp (2026-12-09T12:35:58Z) puts a letter right after the day.
const ISO = /(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g;
const MDY = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi');
const DMY = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH},?\\s+(\\d{4})\\b`, 'gi');

const day = (y: string | number, m: number, d: string | number) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const monthOf = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

/** The calendar days a text names, as YYYY-MM-DD. */
export function datesIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(ISO)) out.add(day(m[1], Number(m[2]), m[3]));
  for (const m of text.matchAll(MDY)) out.add(day(m[3], monthOf(m[1]), m[2]));
  for (const m of text.matchAll(DMY)) out.add(day(m[3], monthOf(m[2]), m[1]));
  return out;
}

/** What the run's tools returned, as the days they name. */
export class Evidence {
  #days = new Set<string>();
  #any = false;

  add(text: string): void {
    this.#any = true;
    for (const d of datesIn(text)) this.#days.add(d);
  }

  /** The days the answer names that no tool result showed; none when the run read nothing. */
  unsupported(answer: string, today?: string): string[] {
    if (!this.#any) return [];
    return [...datesIn(answer)].filter(d => !this.#days.has(d) && d !== today);
  }
}
