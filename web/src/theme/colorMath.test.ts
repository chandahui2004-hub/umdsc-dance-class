import { describe, it, expect } from 'vitest';
import {
  hexToRgb,
  rgbToHex,
  rgbToHsv,
  hsvToRgb,
  parseColorCode,
  resolveColorToHex,
  getContrastTextColor
} from './colorMath';

describe('colorMath utilities', () => {
  it('converts 3-digit and 6-digit hex codes to RGB and back', () => {
    expect(hexToRgb('#FF5500')).toEqual({ r: 255, g: 85, b: 0 });
    expect(hexToRgb('#f50')).toEqual({ r: 255, g: 85, b: 0 });
    expect(hexToRgb('#750716')).toEqual({ r: 117, g: 7, b: 22 });
    expect(hexToRgb('not-a-color')).toBeNull();

    expect(rgbToHex(255, 85, 0)).toBe('#FF5500');
    expect(rgbToHex(0, 0, 0)).toBe('#000000');
    expect(rgbToHex(300, -10, 128.6)).toBe('#FF0081');
  });

  it('round-trips RGB <-> HSV cleanly across primaries, neutrals, and custom colors', () => {
    const samples = [
      { r: 255, g: 0, b: 0 },
      { r: 0, g: 255, b: 0 },
      { r: 0, g: 0, b: 255 },
      { r: 255, g: 154, b: 62 },
      { r: 117, g: 7, b: 22 },
      { r: 0, g: 0, b: 0 },
      { r: 255, g: 255, b: 255 },
      { r: 128, g: 128, b: 128 }
    ];

    for (const rgb of samples) {
      const hsv = rgbToHsv(rgb);
      const back = hsvToRgb(hsv);
      expect(Math.abs(back.r - rgb.r)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.g - rgb.g)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.b - rgb.b)).toBeLessThanOrEqual(1);
    }
  });

  it('parses hex codes with or without #, 3-digit hex, and rgb(r, g, b) strings into canonical uppercase #RRGGBB', () => {
    expect(parseColorCode('#ff5500')).toBe('#FF5500');
    expect(parseColorCode('ff5500')).toBe('#FF5500');
    expect(parseColorCode('#f50')).toBe('#FF5500');
    expect(parseColorCode('f50')).toBe('#FF5500');
    expect(parseColorCode('rgb(117, 7, 22)')).toBe('#750716');
    expect(parseColorCode('RGB( 255 , 85 , 0 )')).toBe('#FF5500');
    expect(parseColorCode('117, 7, 22')).toBe('#750716');
    expect(parseColorCode('rgb(300, 0, 0)')).toBeNull();
    expect(parseColorCode('#GGGGGG')).toBeNull();
    expect(parseColorCode('')).toBeNull();
  });

  it('resolves preset keys, CSS variables, hex, and rgb() values to canonical hex', () => {
    expect(resolveColorToHex('orange')).toBe('#FF9A3E');
    expect(resolveColorToHex('var(--c-orange)')).toBe('#FF9A3E');
    expect(resolveColorToHex('var(--neon-pink)')).toBe('#FF3EA5');
    expect(resolveColorToHex('peach')).toBe('#3B2C7A');
    expect(resolveColorToHex('#750716')).toBe('#750716');
    expect(resolveColorToHex('rgb(62, 230, 255)')).toBe('#3EE6FF');
    expect(resolveColorToHex('')).toBeNull();
  });

  it('picks readable light text for dark RGB colors and dark text for bright neon colors', () => {
    expect(getContrastTextColor('#750716')).toBe('var(--text-1)');
    expect(getContrastTextColor('#000000')).toBe('var(--text-1)');
    expect(getContrastTextColor('#1A237E')).toBe('var(--text-1)');
    expect(getContrastTextColor('peach')).toBe('var(--text-1)');
    expect(getContrastTextColor('var(--c-navy)')).toBe('var(--text-1)');

    expect(getContrastTextColor('#FF9A3E')).toBe('var(--on-neon)');
    expect(getContrastTextColor('#3EE6FF')).toBe('var(--on-neon)');
    expect(getContrastTextColor('#4DFF9A')).toBe('var(--on-neon)');
    expect(getContrastTextColor('#FFD23E')).toBe('var(--on-neon)');
    expect(getContrastTextColor('#FFFFFF')).toBe('var(--on-neon)');
    expect(getContrastTextColor('orange')).toBe('var(--on-neon)');
  });
});
