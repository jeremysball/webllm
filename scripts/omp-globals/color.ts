type RGB = [number, number, number];
type ColorFormat = 'hex' | '[rgb]' | 'ansi-256' | 'ansi-16m' | 'ansi-16';

let context: OffscreenCanvasRenderingContext2D | null | undefined;

function cssRgb(color: string): RGB | null {
  if (color.trim().toLowerCase() === 'currentcolor') return null;
  context ??= new OffscreenCanvas(1, 1).getContext('2d', {
    willReadFrequently: true,
  });
  if (!context) throw new Error('OffscreenCanvas 2D is required for Bun.color');
  const sentinel = '#000000';
  context.fillStyle = sentinel;
  context.fillStyle = color;
  const normalized = context.fillStyle;
  if (typeof normalized !== 'string') return null;
  if (normalized === sentinel) {
    context.fillStyle = '#ffffff';
    context.fillStyle = color;
    if (context.fillStyle !== sentinel) return null;
  }
  if (/^#[\da-f]{6}$/i.test(normalized)) {
    const value = Number.parseInt(normalized.slice(1), 16);
    return [value >> 16, (value >> 8) & 255, value & 255];
  }
  const match = /^rgba?\((\d+), *(\d+), *(\d+)/.exec(normalized);
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3])];
  // Modern color spaces may serialize as CSS instead of an sRGB triple.
  context.fillStyle = `rgb(from ${normalized} r g b / 1)`;
  context.globalCompositeOperation = 'copy';
  context.fillRect(0, 0, 1, 1);
  const data = context.getImageData(0, 0, 1, 1).data;
  const pixel = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return [pixel.getUint8(0), pixel.getUint8(1), pixel.getUint8(2)];
}

// Xterm's RGB cube starts at 0 and then uses steps of 40 from 95 to 255.
function nearestCube(channel: number): number {
  if (channel < 47.5) return 0;
  return Math.max(1, Math.round((channel - 95) / 40) + 1);
}

function cubeChannel(index: number): number {
  return index === 0 ? 0 : 55 + index * 40;
}

function ansi256([r, g, b]: RGB): number {
  const cr = nearestCube(r);
  const cg = nearestCube(g);
  const cb = nearestCube(b);
  const cubeDistance = (r - cubeChannel(cr)) ** 2
    + (g - cubeChannel(cg)) ** 2 + (b - cubeChannel(cb)) ** 2;
  const grayIndex = Math.max(0, Math.min(23,
    Math.round(((r + g + b) / 3 - 8) / 10),
  ));
  const gray = 8 + grayIndex * 10;
  const grayDistance = (r - gray) ** 2 + (g - gray) ** 2 + (b - gray) ** 2;
  return grayDistance < cubeDistance
    ? 232 + grayIndex
    : 16 + 36 * cr + 6 * cg + cb;
}

const ANSI16_PALETTE = [
  0x000000, 0xaa0000, 0x00aa00, 0xaa5500,
  0x0000aa, 0xaa00aa, 0x00aaaa, 0xaaaaaa,
  0x555555, 0xff0000, 0x00ff00, 0xffff00,
  0x0000ff, 0xff00ff, 0x00ffff, 0xffffff,
];

function ansi16([r, g, b]: RGB): number {
  let nearest = 0;
  let distance = Infinity;
  for (const [index, rgb] of ANSI16_PALETTE.entries()) {
    const dr = r - (rgb >> 16);
    const dg = g - ((rgb >> 8) & 255);
    const db = b - (rgb & 255);
    const squared = dr ** 2 + dg ** 2 + db ** 2;
    if (squared >= distance) continue;
    distance = squared;
    nearest = index;
  }
  return nearest < 8 ? 30 + nearest : 90 + nearest - 8;
}

function channel(value: number): number {
  return Math.max(0, Math.min(Math.round(value), 255));
}

export function color(
  value: string | readonly [number, number, number, number?],
  format: ColorFormat,
): string | RGB | null {
  const rgb = typeof value === 'string' ? cssRgb(value) : (
    [channel(value[0]), channel(value[1]), channel(value[2])] satisfies RGB
  );
  if (!rgb) return null;
  switch (format) {
    case '[rgb]': return rgb;
    case 'hex': {
      const packed = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
      return `#${packed.toString(16).padStart(6, '0')}`;
    }
    case 'ansi-256': return `\x1b[38;5;${String(ansi256(rgb))}m`;
    case 'ansi-16m': return `\x1b[38;2;${rgb.join(';')}m`;
    case 'ansi-16': return `\x1b[${String(ansi16(rgb))}m`;
  }
}
