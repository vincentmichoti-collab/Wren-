// The point locator: a target given as {"see": "…"} (what is on the screen, in words) is found on a fresh screenshot by
// a vision model the user chose for it (UI-TARS, or any model that can see), and acted on as the point it names. The
// agent's model decides what to act on; the locator only says where it is.
import { streamTurn } from '@src/llm';
import type { ResolvedModel } from './run';
import { turnEffort } from './run';

export const LOCATE_SYSTEM =
  'You point at things on a screenshot. Answer with one point inside the element the user describes, in this ' +
  'image\'s pixels, as {"x": 120, "y": 48}. If it is not on the image, answer none.';

/** Gemini models point in their trained form: [y, x] on a 0–1000 grid over the image. */
export const LOCATE_SYSTEM_GRID =
  'You point at things on a screenshot. Answer with one point inside the element the user describes, as ' +
  '[y, x] normalized to 0-1000 over the image, for example [412, 87]. If it is not on the image, answer none.';

/** Whether a model points on the 0–1000 grid rather than in pixels. */
export function pointsOnGrid(model: string): boolean {
  return /gemini|gemma/i.test(model);
}

/**
 * The located point in the screenshot's pixels: a grid answer is scaled; a pixel answer outside the image is no point.
 */
export function toPixels(
  answer: string,
  size: { width: number; height: number } | undefined,
  grid: boolean,
): Located | null {
  if (grid) {
    const yx = answer.match(/\[\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/);
    const p = yx ? { x: Number(yx[2]), y: Number(yx[1]) } : parseLocated(answer);
    if (!p || !size || p.x > 1000 || p.y > 1000) return p && !size ? { x: Math.round(p.x), y: Math.round(p.y) } : null;
    return { x: Math.round((p.x / 1000) * size.width), y: Math.round((p.y / 1000) * size.height) };
  }
  const p = parseLocated(answer);
  if (!p) return null;
  if (size && (p.x > size.width || p.y > size.height)) return null;
  return p;
}

/** The prompt's line about "see" targets, when the user chose a locator model. */
export const LOCATE_GUIDE =
  '- A target can also be {"see":"…"}: what is on the screen, in words ("the paper-plane Send icon", "the second ' +
  'photo"). A locator model finds its point on a new screenshot, and the result says where it landed.';

export interface Located {
  x: number;
  y: number;
}

/** The point in the locator's answer: {"x": 1, "y": 2}, x=1 y=2 or "1, 2"; null for none or no point. */
export function parseLocated(text: string): Located | null {
  if (/^\s*none\b/i.test(text)) return null;
  const named = text.match(/\bx"?\s*[:=]\s*(-?\d+(?:\.\d+)?)[\s\S]*?\by"?\s*[:=]\s*(-?\d+(?:\.\d+)?)/i);
  const plain = named ?? text.match(/(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)/);
  if (!plain) return null;
  const x = Math.round(Number(plain[1]));
  const y = Math.round(Number(plain[2]));
  return x >= 0 && y >= 0 ? { x, y } : null;
}

/** Asks the locator once; the point, or a one-line reason it gave none. */
export async function locate(
  model: ResolvedModel,
  image: { data: string; mediaType: string; width?: number; height?: number },
  describe: string,
  signal: AbortSignal,
): Promise<Located | string> {
  const grid = pointsOnGrid(model.ref.model);
  const size = image.width && image.height ? { width: image.width, height: image.height } : undefined;
  const { reasoning, noneRetry } = turnEffort(model, 'none');
  const reply = await streamTurn({
    chat: model.chat,
    system: grid
      ? LOCATE_SYSTEM_GRID
      : size
        ? `${LOCATE_SYSTEM} The image is ${size.width}×${size.height} pixels.`
        : LOCATE_SYSTEM,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image' as const, image: image.data, mediaType: image.mediaType },
          { type: 'text' as const, text: describe },
        ],
      },
    ],
    maxOutputTokens: 60,
    reasoning,
    noneRetry,
    signal,
    retry: { attempts: 2, baseMs: 500, maxMs: 2_000 },
  });
  if (reply.error || reply.finish === 'aborted')
    return `the locator model failed: ${(reply.error?.message ?? 'stopped').slice(0, 160)}`;
  const point = toPixels(reply.text, size, grid);
  return point ?? `the locator found no "${describe.slice(0, 80)}" on the screen.`;
}
