export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface HsvColor {
  h: number;
  s: number;
  v: number;
}

/** Canonical hex equivalents for theme preset color keys (mirrors web/src/theme/tokens.css). */
export const PRESET_HEX_MAP: Record<string, string> = {
  green: '#4DFF9A',
  blue: '#3EE6FF',
  orange: '#FF9A3E',
  pink: '#FF3EA5',
  yellow: '#FFD23E',
  red: '#FF6B8B',
  navy: '#1A1440',
  lavender: '#B58CFF',
  peach: '#3B2C7A',
  darkgreen: '#22C77A',
  brown: '#C9733A',
  darkpurple: '#7A2BB8',
  grey: '#6B5BA8',
  darkgrey: '#6B5BA8',
  gold: '#FFD23E',
  cyan: '#3EE6FF',
  lilac: '#B58CFF'
};

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const rr = clampByte(r).toString(16).padStart(2, '0');
  const gg = clampByte(g).toString(16).padStart(2, '0');
  const bb = clampByte(b).toString(16).padStart(2, '0');
  return `#${rr}${gg}${bb}`.toUpperCase();
}

export function hexToRgb(hex: string): RgbColor | null {
  if (!hex || typeof hex !== 'string') return null;
  const trimmed = hex.trim();
  const match = trimmed.match(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (!match) return null;
  const digits = match[1];
  const full =
    digits.length === 3
      ? digits
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : digits;
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16)
  };
}

export function rgbToHsv({ r, g, b }: RgbColor): HsvColor {
  const rn = clampByte(r) / 255;
  const gn = clampByte(g) / 255;
  const bn = clampByte(b) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === rn) {
      h = 60 * (((gn - bn) / delta) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / delta + 2);
    } else {
      h = 60 * ((rn - gn) / delta + 4);
    }
  }
  if (h < 0) h += 360;

  const s = max === 0 ? 0 : delta / max;
  const v = max;
  return { h, s, v };
}

export function hsvToRgb({ h, s, v }: HsvColor): RgbColor {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(1, s));
  const vn = Math.max(0, Math.min(1, v));

  const c = vn * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = vn - c;

  let rp = 0;
  let gp = 0;
  let bp = 0;

  if (hn < 60) {
    rp = c;
    gp = x;
  } else if (hn < 120) {
    rp = x;
    gp = c;
  } else if (hn < 180) {
    gp = c;
    bp = x;
  } else if (hn < 240) {
    gp = x;
    bp = c;
  } else if (hn < 300) {
    rp = x;
    bp = c;
  } else {
    rp = c;
    bp = x;
  }

  return {
    r: clampByte((rp + m) * 255),
    g: clampByte((gp + m) * 255),
    b: clampByte((bp + m) * 255)
  };
}

/**
 * Parses a user-entered color code (#RGB, #RRGGBB, RGB/RRGGBB, rgb(r, g, b), or "r, g, b")
 * into canonical uppercase #RRGGBB. Returns null if invalid or out of range.
 */
export function parseColorCode(input: string): string | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const rgbMatch = trimmed.match(/^(?:rgba?\s*\(\s*)?(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*\))?$/i);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (r <= 255 && g <= 255 && b <= 255) {
      return rgbToHex(r, g, b);
    }
    return null;
  }

  const rgb = hexToRgb(trimmed);
  if (!rgb) return null;
  return rgbToHex(rgb.r, rgb.g, rgb.b);
}

/**
 * Resolves theme preset keys, CSS variables (var(--c-*), var(--neon-*)), hex, or rgb()
 * strings into a canonical uppercase #RRGGBB hex string.
 */
export function resolveColorToHex(color?: string | null): string | null {
  if (!color || typeof color !== 'string') return null;
  const trimmed = color.trim();
  if (!trimmed) return null;

  const varMatch = trimmed.match(/^var\(\s*--(?:c|neon)-([a-z]+)\s*\)$/i);
  if (varMatch) {
    const mapped = PRESET_HEX_MAP[varMatch[1].toLowerCase()];
    if (mapped) return mapped;
  }

  const preset = PRESET_HEX_MAP[trimmed.toLowerCase()];
  if (preset) return preset;

  return parseColorCode(trimmed);
}

function channelToLinear(channel: number): number {
  const s = clampByte(channel) / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function getRelativeLuminance(rgb: RgbColor): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

// Luminance of theme foreground tokens: --text-1 (#F4ECFF) and --on-neon (#0B0618)
const LIGHT_TEXT_LUMINANCE = getRelativeLuminance({ r: 0xf4, g: 0xec, b: 0xff });
const DARK_TEXT_LUMINANCE = getRelativeLuminance({ r: 0x0b, g: 0x06, b: 0x18 });

/**
 * Picks the higher-contrast theme foreground token (var(--text-1) or var(--on-neon))
 * for text rendered on top of a given background color.
 */
export function getContrastTextColor(backgroundColor?: string | null): string {
  const hex = resolveColorToHex(backgroundColor);
  if (!hex) return 'var(--on-neon)';
  const rgb = hexToRgb(hex);
  if (!rgb) return 'var(--on-neon)';

  const bgLum = getRelativeLuminance(rgb);
  const contrastWithLight =
    (Math.max(LIGHT_TEXT_LUMINANCE, bgLum) + 0.05) /
    (Math.min(LIGHT_TEXT_LUMINANCE, bgLum) + 0.05);
  const contrastWithDark =
    (Math.max(DARK_TEXT_LUMINANCE, bgLum) + 0.05) /
    (Math.min(DARK_TEXT_LUMINANCE, bgLum) + 0.05);

  return contrastWithLight > contrastWithDark ? 'var(--text-1)' : 'var(--on-neon)';
}
