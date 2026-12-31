import React, { useEffect, useRef, useState } from 'react';
import { Check, Palette, Sparkles } from 'lucide-react';
import {
  COLOR_THEME_OPTIONS,
  type ColorThemeId,
  resolveActiveThemeKey,
} from '../lib/colorThemes';
import { type IndustryId, resolveIndustryDefinition } from '../lib/industryRegistry';

interface ColorThemePickerProps {
  value: ColorThemeId;
  activeIndustryId: IndustryId;
  onChange: (themeId: ColorThemeId) => void;
  variant?: 'popover' | 'grid';
}

export const ColorThemePicker: React.FC<ColorThemePickerProps> = ({
  value,
  activeIndustryId,
  onChange,
  variant = 'grid',
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const industryDef = resolveIndustryDefinition(activeIndustryId);
  const effectiveKey = resolveActiveThemeKey(value, activeIndustryId);
  const effectiveOption =
    COLOR_THEME_OPTIONS.find((t) => t.id === effectiveKey) || COLOR_THEME_OPTIONS[1];

  useEffect(() => {
    if (!open || variant !== 'popover') return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open, variant]);

  if (variant === 'popover') {
    return (
      <div className="relative" ref={containerRef}>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label="Change color theme"
          title={`Color Theme: ${value === 'auto' ? `Auto (${effectiveOption.label})` : effectiveOption.label}`}
          className="inline-flex items-center gap-1.5 p-2 sm:px-2.5 text-[#102A43] dark:text-slate-300 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl transition-colors cursor-pointer"
        >
          <span
            className="w-4 h-4 rounded-full border border-white dark:border-slate-900 shadow-xs shrink-0"
            style={{
              background: `linear-gradient(135deg, ${effectiveOption.primaryHex} 55%, ${effectiveOption.accentHex} 55%)`,
            }}
          />
          <Palette className="w-3.5 h-3.5 hidden sm:block text-[#64748B] dark:text-slate-400" />
        </button>

        {open && (
          <div className="absolute right-0 mt-2 w-72 sm:w-80 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded-2xl shadow-xl z-50 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-extrabold text-[#102A43] dark:text-white">
                  Color Theme
                </div>
                <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                  Switch colors freely in light or dark mode
                </div>
              </div>
              {value !== 'auto' && (
                <button
                  type="button"
                  onClick={() => {
                    onChange('auto');
                    setOpen(false);
                  }}
                  className="text-[10px] font-bold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
                >
                  Auto
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-1.5 max-h-72 overflow-y-auto pr-0.5">
              {COLOR_THEME_OPTIONS.map((opt) => {
                const isSelected = value === opt.id;
                const swatchPrimary = opt.id === 'auto' ? industryDef.primaryHex : opt.primaryHex;
                const swatchAccent = opt.id === 'auto' ? industryDef.accentHex : opt.accentHex;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      onChange(opt.id);
                      setOpen(false);
                    }}
                    className={`group flex flex-col items-center gap-1.5 p-2 rounded-xl border text-center transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#EFF6FF] dark:bg-blue-950/60 border-[#1565C0] dark:border-blue-400'
                        : 'bg-[#F4F7FB]/60 dark:bg-slate-800/70 border-[#E5EAF0] dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-500'
                    }`}
                  >
                    <span
                      className="relative w-7 h-7 rounded-full border-2 border-white dark:border-slate-900 shadow-sm flex items-center justify-center shrink-0"
                      style={{
                        background: `linear-gradient(135deg, ${swatchPrimary} 55%, ${swatchAccent} 55%)`,
                      }}
                    >
                      {isSelected ? (
                        <Check className="w-3.5 h-3.5 text-white drop-shadow-xs" />
                      ) : opt.id === 'auto' ? (
                        <Sparkles className="w-3 h-3 text-white drop-shadow-xs" />
                      ) : null}
                    </span>
                    <span className="text-[10px] font-bold leading-tight text-[#102A43] dark:text-slate-100 line-clamp-1">
                      {opt.id === 'auto' ? 'Auto' : opt.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
      {COLOR_THEME_OPTIONS.map((opt) => {
        const isSelected = value === opt.id;
        const swatchPrimary = opt.id === 'auto' ? industryDef.primaryHex : opt.primaryHex;
        const swatchAccent = opt.id === 'auto' ? industryDef.accentHex : opt.accentHex;
        const swatchTopbar = opt.id === 'auto' ? industryDef.darkHex : opt.topbarHex;

        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`group p-3 rounded-xl border text-left transition-all cursor-pointer flex flex-col gap-2 ${
              isSelected
                ? 'bg-[#EFF6FF] dark:bg-blue-950/60 border-[#1565C0] dark:border-blue-400 ring-1 ring-[#1565C0]'
                : 'bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-500'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center -space-x-1.5">
                <span
                  className="w-5 h-5 rounded-full border-2 border-white dark:border-slate-900 shadow-xs"
                  style={{ backgroundColor: swatchTopbar }}
                />
                <span
                  className="w-5 h-5 rounded-full border-2 border-white dark:border-slate-900 shadow-xs"
                  style={{ backgroundColor: swatchPrimary }}
                />
                <span
                  className="w-5 h-5 rounded-full border-2 border-white dark:border-slate-900 shadow-xs"
                  style={{ backgroundColor: swatchAccent }}
                />
              </div>
              {isSelected ? (
                <span className="w-5 h-5 rounded-full bg-[#1565C0] text-white flex items-center justify-center shrink-0">
                  <Check className="w-3 h-3" />
                </span>
              ) : opt.id === 'auto' ? (
                <Sparkles className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              ) : null}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                {opt.label}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                {opt.id === 'auto' ? `Matches ${industryDef.label}` : opt.subtitle}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
};
