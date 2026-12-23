// Client-side image preparation. Re-drawing through a canvas applies the photo's EXIF orientation (createImageBitmap with
// imageOrientation 'from-image'), strips EXIF metadata such as camera serials and embedded GPS, and compresses.
// The server checks the result again; nothing here is trusted by the server.

export async function fileToBitmap(file: Blob): Promise<ImageBitmap> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Choose a JPEG, PNG or WebP image.');
  if (file.size > 15 * 1024 * 1024) throw new Error('That image is larger than 15 MB. Choose a smaller one.');
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions); }
  catch { throw new Error('That file could not be read as an image.'); }
}

export interface View { zoom: number; x: number; y: number; rotate: number }  // x/y: pan in output pixels; rotate: 0/90/180/270

/** draw a source into a square output with zoom, pan and rotation (cover-fit at zoom 1) */
export function renderSquare(src: CanvasImageSource & { width: number; height: number }, v: View, size: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, size, size);
  const turned = v.rotate % 180 !== 0;
  const w = turned ? src.height : src.width, h = turned ? src.width : src.height;
  const scale = (size / Math.min(w, h)) * v.zoom;
  g.translate(size / 2 + v.x, size / 2 + v.y);
  g.rotate((v.rotate * Math.PI) / 180);
  g.scale(scale, scale);
  g.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

/** scale a source so its longer side is at most maxSide */
export function fit(src: CanvasImageSource & { width: number; height: number }, maxSide: number, mirror = false): HTMLCanvasElement {
  const k = Math.min(1, maxSide / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * k); c.height = Math.round(src.height * k);
  const g = c.getContext('2d')!;
  if (mirror) { g.translate(c.width, 0); g.scale(-1, 1); }
  g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

export const jpeg = (c: HTMLCanvasElement, q = 0.82): string => c.toDataURL('image/jpeg', q);
/** a square centre thumbnail */
export function thumbOf(c: HTMLCanvasElement, size = 128): string {
  const s = Math.min(c.width, c.height);
  const t = document.createElement('canvas');
  t.width = t.height = size;
  t.getContext('2d')!.drawImage(c, (c.width - s) / 2, (c.height - s) / 2, s, s, 0, 0, size, size);
  return jpeg(t, 0.75);
}
