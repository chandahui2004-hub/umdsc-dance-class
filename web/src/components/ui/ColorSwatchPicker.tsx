import React, { useState, useEffect, useRef } from 'react';
import {
  hexToRgb,
  rgbToHex,
  rgbToHsv,
  hsvToRgb,
  parseColorCode,
  resolveColorToHex,
  getContrastTextColor,
  type HsvColor
} from '../../theme/colorMath';

export interface SwatchOption {
  key: string;
  label: string;
  css: string;
  isCustom?: boolean;
}

export const DEFAULT_SWATCHES: SwatchOption[] = [
  { key: 'green', label: 'GREEN', css: 'var(--c-green)' },
  { key: 'blue', label: 'BLUE', css: 'var(--c-blue)' },
  { key: 'orange', label: 'ORANGE', css: 'var(--c-orange)' },
  { key: 'pink', label: 'PINK', css: 'var(--c-pink)' },
  { key: 'yellow', label: 'YELLOW', css: 'var(--c-yellow)' },
  { key: 'lavender', label: 'LAVENDER', css: 'var(--c-lavender)' },
  { key: 'peach', label: 'PEACH', css: 'var(--c-peach)' },
  { key: 'darkgreen', label: 'DARK GREEN', css: 'var(--c-darkgreen)' }
];

const CUSTOM_COLORS_STORAGE_KEY = 'umdsc:custom-swatch-colors';
const FALLBACK_HEX = '#FF5500';

function loadCustomColors(): SwatchOption[] {
  try {
    const raw = localStorage.getItem(CUSTOM_COLORS_STORAGE_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (Array.isArray(list)) {
      return list.map((item: any) => ({
        key: item.key || item.css,
        label: item.label || item.key,
        css: item.css || item.key,
        isCustom: true
      }));
    }
  } catch {
    // fallback
  }
  return [];
}

function saveCustomColors(colors: SwatchOption[]) {
  try {
    localStorage.setItem(CUSTOM_COLORS_STORAGE_KEY, JSON.stringify(colors));
  } catch {
    // ignore
  }
}

function hsvFromValue(value: string): HsvColor {
  const hex = resolveColorToHex(value) || FALLBACK_HEX;
  const rgb = hexToRgb(hex) || { r: 255, g: 85, b: 0 };
  return rgbToHsv(rgb);
}

const PixelRgbIcon: React.FC = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 14 14"
    aria-hidden="true"
    className="shrink-0"
  >
    <rect x="0" y="0" width="6" height="6" fill="#FF3EA5" stroke="#05030F" strokeWidth="1" />
    <rect x="8" y="0" width="6" height="6" fill="#4DFF9A" stroke="#05030F" strokeWidth="1" />
    <rect x="0" y="8" width="6" height="6" fill="#3EE6FF" stroke="#05030F" strokeWidth="1" />
    <rect x="8" y="8" width="6" height="6" fill="#FFD23E" stroke="#05030F" strokeWidth="1" />
  </svg>
);

export interface ColorSwatchPickerProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}

export const ColorSwatchPicker: React.FC<ColorSwatchPickerProps> = ({
  value,
  onChange,
  label = 'COLOR SWATCH'
}) => {
  const [customColors, setCustomColors] = useState<SwatchOption[]>(loadCustomColors);
  const [isPlateOpen, setIsPlateOpen] = useState(false);
  const [hsv, setHsv] = useState<HsvColor>(() => hsvFromValue(value));
  const [codeInput, setCodeInput] = useState<string>(
    () => resolveColorToHex(value) || FALLBACK_HEX
  );
  const [codeError, setCodeError] = useState<string | null>(null);

  const hsvRef = useRef<HsvColor>(hsv);
  hsvRef.current = hsv;

  const isDraggingSvRef = useRef(false);
  const isDraggingHueRef = useRef(false);
  const svPlateRef = useRef<HTMLDivElement>(null);
  const hueBarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    saveCustomColors(customColors);
  }, [customColors]);

  // Keep RGB plate synced if the controlled `value` changes externally (e.g. clicking a preset)
  useEffect(() => {
    const resolvedHex = resolveColorToHex(value);
    if (!resolvedHex) return;
    const currentRgb = hsvToRgb(hsvRef.current);
    const currentHex = rgbToHex(currentRgb.r, currentRgb.g, currentRgb.b);
    if (resolvedHex.toUpperCase() !== currentHex.toUpperCase()) {
      const nextRgb = hexToRgb(resolvedHex);
      if (nextRgb) {
        const nextHsv = rgbToHsv(nextRgb);
        // Preserve hue if the new color is achromatic (black/white/gray)
        const preservedHsv: HsvColor =
          nextHsv.s === 0 || nextHsv.v === 0
            ? { h: hsvRef.current.h, s: nextHsv.s, v: nextHsv.v }
            : nextHsv;
        hsvRef.current = preservedHsv;
        setHsv(preservedHsv);
        setCodeInput(resolvedHex);
      }
    }
  }, [value]);

  const allSwatches = [...DEFAULT_SWATCHES, ...customColors];

  const currentRgb = hsvToRgb(hsv);
  const currentHex = rgbToHex(currentRgb.r, currentRgb.g, currentRgb.b);
  const previewTextColor = getContrastTextColor(currentHex);

  const activeSwatch = allSwatches.find(
    (s) => s.key === value || s.css.toLowerCase() === value.toLowerCase()
  );
  const activeDisplayLabel = activeSwatch ? activeSwatch.label : currentHex;
  const activeDisplayCss = activeSwatch ? activeSwatch.css : currentHex;

  const commitHsv = (next: HsvColor) => {
    const clamped: HsvColor = {
      h: Math.max(0, Math.min(360, next.h)),
      s: Math.max(0, Math.min(1, next.s)),
      v: Math.max(0, Math.min(1, next.v))
    };
    hsvRef.current = clamped;
    setHsv(clamped);
    const rgb = hsvToRgb(clamped);
    const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
    setCodeInput(hex);
    setCodeError(null);
    onChange(hex);
  };

  const updateSvFromPointer = (clientX: number, clientY: number) => {
    const el = svPlateRef.current;
    if (!el || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const s = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    commitHsv({ h: hsvRef.current.h, s, v });
  };

  const updateHueFromPointer = (clientX: number) => {
    const el = hueBarRef.current;
    if (!el || !Number.isFinite(clientX)) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const h = ratio * 360;
    commitHsv({ h, s: hsvRef.current.s, v: hsvRef.current.v });
  };

  const handleSvPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    isDraggingSvRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    updateSvFromPointer(e.clientX, e.clientY);
  };

  const handleSvPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSvRef.current) return;
    updateSvFromPointer(e.clientX, e.clientY);
  };

  const handleSvPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    isDraggingSvRef.current = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

  const handleSvKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.01 : 0.05;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitHsv({ ...hsvRef.current, s: hsvRef.current.s + step });
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitHsv({ ...hsvRef.current, s: hsvRef.current.s - step });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      commitHsv({ ...hsvRef.current, v: hsvRef.current.v + step });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      commitHsv({ ...hsvRef.current, v: hsvRef.current.v - step });
    }
  };

  const handleHuePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    isDraggingHueRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    updateHueFromPointer(e.clientX);
  };

  const handleHuePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingHueRef.current) return;
    updateHueFromPointer(e.clientX);
  };

  const handleHuePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    isDraggingHueRef.current = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

  const handleHueKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 1 : 5;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      commitHsv({ ...hsvRef.current, h: Math.min(360, hsvRef.current.h + step) });
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      commitHsv({ ...hsvRef.current, h: Math.max(0, hsvRef.current.h - step) });
    }
  };

  const handleRgbChannelChange = (channel: 'r' | 'g' | 'b', raw: string) => {
    const parsed = raw.trim() === '' ? 0 : Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(0, Math.min(255, Math.round(parsed)));
    const nextRgb = { ...currentRgb, [channel]: clamped };
    const nextHsvRaw = rgbToHsv(nextRgb);
    const nextHsv: HsvColor =
      nextHsvRaw.s === 0 || nextHsvRaw.v === 0
        ? { h: hsvRef.current.h, s: nextHsvRaw.s, v: nextHsvRaw.v }
        : nextHsvRaw;
    hsvRef.current = nextHsv;
    setHsv(nextHsv);
    const nextHex = rgbToHex(nextRgb.r, nextRgb.g, nextRgb.b);
    setCodeInput(nextHex);
    setCodeError(null);
    onChange(nextHex);
  };

  const handleCodeInputChange = (raw: string) => {
    setCodeInput(raw);
    setCodeError(null);
    const parsedHex = parseColorCode(raw);
    if (parsedHex) {
      const parsedRgb = hexToRgb(parsedHex);
      if (parsedRgb) {
        const nextHsvRaw = rgbToHsv(parsedRgb);
        const nextHsv: HsvColor =
          nextHsvRaw.s === 0 || nextHsvRaw.v === 0
            ? { h: hsvRef.current.h, s: nextHsvRaw.s, v: nextHsvRaw.v }
            : nextHsvRaw;
        hsvRef.current = nextHsv;
        setHsv(nextHsv);
        onChange(parsedHex);
      }
    }
  };

  const handleSaveColor = () => {
    const parsedHex = parseColorCode(codeInput);
    if (!parsedHex) {
      setCodeError('Enter a valid hex (#FF5500) or RGB (rgb(255, 85, 0)) code.');
      return;
    }

    const existing = allSwatches.find(
      (s) =>
        s.key.toLowerCase() === parsedHex.toLowerCase() ||
        s.css.toLowerCase() === parsedHex.toLowerCase()
    );

    if (existing) {
      onChange(existing.key);
      setCodeInput(parsedHex);
      setIsPlateOpen(false);
      setCodeError(null);
      return;
    }

    const newOption: SwatchOption = {
      key: parsedHex,
      label: parsedHex,
      css: parsedHex,
      isCustom: true
    };

    setCustomColors((prev) => [...prev, newOption]);
    onChange(parsedHex);
    setCodeInput(parsedHex);
    setIsPlateOpen(false);
    setCodeError(null);
  };

  const handleRemoveCustomColor = (e: React.MouseEvent, colorKey: string) => {
    e.stopPropagation();
    setCustomColors((prev) => prev.filter((c) => c.key !== colorKey));
    if (value.toLowerCase() === colorKey.toLowerCase()) {
      onChange(DEFAULT_SWATCHES[0].key);
    }
  };

  const isSelected = (swatch: SwatchOption) => {
    if (value === swatch.key) return true;
    if (value.toLowerCase() === swatch.css.toLowerCase()) return true;
    return false;
  };

  const hueColor = `hsl(${Math.round(hsv.h)}, 100%, 50%)`;

  return (
    <div className="space-y-2.5">
      {/* Header Row: Label + Active Color Chip + RGB Plate Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <label className="font-display text-[11px] uppercase tracking-wider text-[var(--text-1)]">
            {label}
          </label>
          <span
            data-testid="active-color-chip"
            className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-[var(--night-2)] border border-[var(--outline)] font-mono text-[13px] text-[var(--text-1)] tabular-nums"
          >
            <span
              className="w-3.5 h-3.5 border border-[var(--outline)] shrink-0"
              style={{ backgroundColor: activeDisplayCss }}
            />
            <span>{activeDisplayLabel}</span>
          </span>
        </div>

        <button
          type="button"
          aria-expanded={isPlateOpen}
          onClick={() => {
            setIsPlateOpen((prev) => !prev);
            setCodeError(null);
          }}
          className={`min-h-[44px] px-3 border-2 border-[var(--outline)] font-display text-[10px] tracking-wider flex items-center gap-2 cursor-pointer shadow-[2px_2px_0_var(--outline)] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none ${
            isPlateOpen
              ? 'bg-[var(--neon-cyan)] text-[var(--on-neon)] font-bold'
              : 'bg-[var(--night-2)] text-[var(--neon-cyan)] hover:bg-[var(--violet-2)]'
          }`}
        >
          <PixelRgbIcon />
          <span>{isPlateOpen ? '▲ CLOSE RGB PLATE' : '+ RGB COLOR PLATE'}</span>
        </button>
      </div>

      {/* Collapsible 8-Bit 2D RGB Color Plate + Hue Bar + R/G/B + Color Code */}
      {isPlateOpen && (
        <div
          data-testid="rgb-color-plate-panel"
          className="p-3 sm:p-4 bg-[var(--night-1)] border-2 border-[var(--outline)] shadow-[3px_3px_0_var(--outline)] space-y-3"
        >
          {/* 2D Saturation / Brightness Plate */}
          <div
            ref={svPlateRef}
            data-testid="rgb-sv-plate"
            role="slider"
            tabIndex={0}
            aria-label="Color saturation and brightness plate"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(hsv.s * 100)}
            aria-valuetext={`${currentHex}, rgb(${currentRgb.r}, ${currentRgb.g}, ${currentRgb.b})`}
            onPointerDown={handleSvPointerDown}
            onPointerMove={handleSvPointerMove}
            onPointerUp={handleSvPointerUp}
            onPointerCancel={handleSvPointerUp}
            onKeyDown={handleSvKeyDown}
            className="relative w-full h-44 sm:h-48 border-2 border-[var(--outline)] select-none touch-none cursor-crosshair focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--neon-cyan)]"
            style={{
              backgroundColor: hueColor,
              backgroundImage:
                'linear-gradient(to top, #000000, transparent), linear-gradient(to right, #FFFFFF, transparent)'
            }}
          >
            <div
              data-testid="rgb-sv-reticle"
              className="absolute w-4 h-4 -translate-x-1/2 -translate-y-1/2 border-2 border-white shadow-[0_0_0_2px_#05030F] pointer-events-none"
              style={{
                left: `${hsv.s * 100}%`,
                top: `${(1 - hsv.v) * 100}%`,
                backgroundColor: currentHex
              }}
            />
          </div>

          {/* Horizontal Hue Rainbow Bar (44px touch target wrapping crisp 20px bar) */}
          <div className="space-y-1">
            <div className="flex items-center justify-between font-display text-[10px] text-[var(--text-2)]">
              <span>HUE SPECTRUM</span>
              <span className="font-mono text-[13px] text-[var(--text-1)] tabular-nums">
                {Math.round(hsv.h)}°
              </span>
            </div>
            <div
              ref={hueBarRef}
              data-testid="rgb-hue-bar"
              role="slider"
              tabIndex={0}
              aria-label="Hue"
              aria-valuemin={0}
              aria-valuemax={360}
              aria-valuenow={Math.round(hsv.h)}
              onPointerDown={handleHuePointerDown}
              onPointerMove={handleHuePointerMove}
              onPointerUp={handleHuePointerUp}
              onPointerCancel={handleHuePointerUp}
              onKeyDown={handleHueKeyDown}
              className="min-h-[44px] py-3 flex items-center cursor-ew-resize select-none touch-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--neon-cyan)]"
            >
              <div
                className="relative w-full h-5 border-2 border-[var(--outline)]"
                style={{
                  backgroundImage:
                    'linear-gradient(to right, #FF0000 0%, #FFFF00 17%, #00FF00 33%, #00FFFF 50%, #0000FF 67%, #FF00FF 83%, #FF0000 100%)'
                }}
              >
                <div
                  className="absolute top-1/2 w-3.5 h-7 -translate-x-1/2 -translate-y-1/2 bg-white border-2 border-[var(--outline)] shadow-[1px_1px_0_var(--outline)] pointer-events-none flex items-center justify-center"
                  style={{ left: `${(hsv.h / 360) * 100}%` }}
                >
                  <span
                    className="w-1.5 h-3.5 border border-[var(--outline)]"
                    style={{ backgroundColor: hueColor }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Live Contrast Badge Preview Strip */}
          <div
            data-testid="rgb-live-preview"
            className="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-[var(--night-2)] border border-[var(--outline)]"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                data-testid="rgb-preview-badge"
                className="px-2.5 py-1 border-2 border-[var(--outline)] shadow-[2px_2px_0_var(--outline)] font-display text-[10px] font-bold uppercase tracking-wider"
                style={{
                  backgroundColor: currentHex,
                  color: previewTextColor
                }}
              >
                STYLE BADGE
              </span>
              <span className="font-mono text-[14px] text-[var(--text-1)] font-bold tabular-nums">
                {currentHex}
              </span>
            </div>
            <span className="font-mono text-[13px] text-[var(--text-2)] tabular-nums">
              rgb({currentRgb.r}, {currentRgb.g}, {currentRgb.b})
            </span>
          </div>

          {/* Synchronized R / G / B Numeric Inputs (0-255) */}
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { key: 'r', short: 'R', aria: 'Red channel', value: currentRgb.r },
                { key: 'g', short: 'G', aria: 'Green channel', value: currentRgb.g },
                { key: 'b', short: 'B', aria: 'Blue channel', value: currentRgb.b }
              ] as const
            ).map((ch) => (
              <label key={ch.key} className="space-y-1 min-w-0">
                <span className="block font-display text-[10px] text-[var(--text-2)]">
                  {ch.short} (0-255)
                </span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={255}
                  aria-label={ch.aria}
                  value={ch.value}
                  onChange={(e) => handleRgbChannelChange(ch.key, e.target.value)}
                  className="w-full min-h-[44px] px-2.5 font-mono text-[15px] tabular-nums px-well"
                />
              </label>
            ))}
          </div>

          {/* Color Code Entry (Hex or RGB) + Save Reusable Swatch */}
          <div className="space-y-1.5 pt-2 border-t border-[var(--outline)]">
            <span className="block font-display text-[10px] text-[var(--text-2)]">
              COLOR CODE (HEX OR RGB)
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                aria-label="Color code"
                value={codeInput}
                onChange={(e) => handleCodeInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSaveColor();
                  }
                }}
                placeholder="#FF5500"
                className="flex-1 min-w-[140px] min-h-[44px] px-2.5 font-mono text-[15px] tabular-nums px-well"
              />
              <button
                type="button"
                onClick={handleSaveColor}
                className="px-3 min-h-[44px] bg-[var(--neon-pink)] text-[var(--on-neon)] font-display text-[10px] font-bold border-2 border-[var(--outline)] shadow-[2px_2px_0_var(--outline)] hover:brightness-110 active:translate-x-[1px] active:translate-y-[1px] active:shadow-none cursor-pointer"
              >
                SAVE COLOR
              </button>
            </div>
            {codeError && (
              <p role="alert" className="font-body text-[13px] text-[var(--neon-red)] font-bold">
                {codeError}
              </p>
            )}
            <p className="font-body text-[12px] text-[var(--text-2)]">
              Drag on the RGB plate, edit R/G/B, or type a code (#FF5500 or rgb(255, 85, 0)). Click SAVE COLOR to pin it as a reusable swatch.
            </p>
          </div>
        </div>
      )}

      {/* Swatch Buttons Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {allSwatches.map((c) => {
          const selected = isSelected(c);
          return (
            <div key={c.key} className="flex items-stretch min-w-0">
              <button
                type="button"
                onClick={() => onChange(c.key)}
                className={`flex-1 min-w-0 min-h-[44px] p-2 border-2 flex items-center justify-between gap-1.5 cursor-pointer transition-all ${
                  selected
                    ? 'px-panel px-neon border-[var(--outline)] font-bold'
                    : 'px-panel border-[var(--outline)]/50 opacity-80 hover:opacity-100'
                }`}
                style={selected ? ({ ['--glow' as any]: c.css } as React.CSSProperties) : undefined}
              >
                <div className="flex items-center gap-2 overflow-hidden min-w-0">
                  <div
                    className="w-7 h-7 border-2 border-[var(--outline)] shrink-0"
                    style={{ backgroundColor: c.css }}
                  />
                  <span className="font-mono text-[13px] truncate text-[var(--text-1)]">
                    {c.label}
                  </span>
                </div>
                {selected && (
                  <span className="text-[10px] font-display text-[var(--text-1)] shrink-0">✓</span>
                )}
              </button>

              {/* Remove button for custom colors (>= 44px tap target) */}
              {c.isCustom && (
                <button
                  type="button"
                  onClick={(e) => handleRemoveCustomColor(e, c.key)}
                  title={`Remove ${c.label}`}
                  aria-label={`Remove color ${c.label}`}
                  className="min-w-[44px] min-h-[44px] bg-[var(--neon-red)] text-[var(--on-neon)] font-display text-[10px] flex items-center justify-center border-2 border-l-0 border-[var(--outline)] hover:brightness-110 active:translate-y-[1px] cursor-pointer shrink-0"
                >
                  ✕
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
