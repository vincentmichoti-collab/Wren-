// Ref labels drawn onto a screenshot in the extension, never in the page (observation stays read-only).
// Uses OffscreenCanvas, available in the service worker.

export interface LabelBox {
  ref: string;
  /** CSS pixels relative to the image's top-left. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The boxes an image presents: those that lie wholly inside it, within a pixel of rounding. Only
 * these are labelled, and only their refs become known to the session with the print of the observation the labels
 * come from: a ref whose element is outside a cropped image, or cut by its edge, was not shown.
 */
export function presentedBoxes<T extends LabelBox>(boxes: T[], image: { width: number; height: number }): T[] {
  const slack = 1;
  return boxes.filter(
    b =>
      b.x >= -slack && b.y >= -slack && b.x + b.width <= image.width + slack && b.y + b.height <= image.height + slack,
  );
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Paints over the boxes of sensitive field values and of frames that were not captured, so a screenshot shows
 * no more than the outline. Without OffscreenCanvas nothing can be painted, and an image with something to hide is
 * not returned (fail closed).
 */
export async function blankBoxes(base64: string, boxes: Omit<LabelBox, 'ref'>[], scale: number): Promise<string> {
  if (!boxes.length) return base64;
  if (typeof OffscreenCanvas === 'undefined') throw new Error('OffscreenCanvas is not available to mask the image');
  const bitmap = await createImageBitmap(new Blob([base64ToBytes(base64) as BlobPart], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext('2d')!;
  g.drawImage(bitmap, 0, 0);
  g.fillStyle = '#9ca3af';
  // A pixel more on every side covers anti-aliased edges and rounding.
  for (const b of boxes)
    g.fillRect((b.x - 1) * scale, (b.y - 1) * scale, (b.width + 2) * scale, (b.height + 2) * scale);
  return blobToBase64(await canvas.convertToBlob({ type: 'image/png' }));
}

export async function drawLabels(base64: string, boxes: LabelBox[], scale: number): Promise<string> {
  if (typeof OffscreenCanvas === 'undefined' || !boxes.length) return base64;
  const bitmap = await createImageBitmap(new Blob([base64ToBytes(base64) as BlobPart], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext('2d')!;
  g.drawImage(bitmap, 0, 0);
  g.lineWidth = Math.max(1, 2 * scale);
  g.font = `bold ${Math.round(11 * scale)}px sans-serif`;
  g.textBaseline = 'top';
  for (const box of boxes) {
    const x = box.x * scale;
    const y = box.y * scale;
    g.strokeStyle = 'rgba(220, 38, 38, 0.9)';
    g.strokeRect(x, y, box.width * scale, box.height * scale);
    const label = box.ref;
    const w = g.measureText(label).width + 4 * scale;
    const h = 14 * scale;
    const ly = y - h >= 0 ? y - h : y;
    g.fillStyle = 'rgba(220, 38, 38, 0.95)';
    g.fillRect(x, ly, w, h);
    g.fillStyle = '#fff';
    g.fillText(label, x + 2 * scale, ly + 1.5 * scale);
  }
  return blobToBase64(await canvas.convertToBlob({ type: 'image/png' }));
}

/** The longest edge of an image sent to the model: enough to read a page, a fraction of a full-size PNG's tokens. */
export const SHOT_MAX_EDGE = 1_280;

/**
 * Shrinks a finished (masked, labelled) PNG to at most SHOT_MAX_EDGE on its long side and encodes it as JPEG. Returns
 * the factor applied, so a point given in the image's pixels maps back to the page. Without OffscreenCanvas the PNG is
 * returned as it is.
 */
export async function compactShot(
  base64: string,
  width: number,
  height: number,
): Promise<{ base64: string; mimeType: 'image/png' | 'image/jpeg'; width: number; height: number; factor: number }> {
  if (typeof OffscreenCanvas === 'undefined') return { base64, mimeType: 'image/png', width, height, factor: 1 };
  const factor = Math.min(1, SHOT_MAX_EDGE / Math.max(width, height, 1));
  const w = Math.max(1, Math.round(width * factor));
  const h = Math.max(1, Math.round(height * factor));
  const bitmap = await createImageBitmap(new Blob([base64ToBytes(base64) as BlobPart], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext('2d')!;
  g.drawImage(bitmap, 0, 0, w, h);
  const out = await blobToBase64(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 }));
  return { base64: out, mimeType: 'image/jpeg', width: w, height: h, factor: w / width };
}
