import type { IndustryId } from './industryRegistry';

export type ColorThemeId =
  | 'auto'
  | 'pharmacy'
  | 'emerald'
  | 'hardware'
  | 'beauty'
  | 'crimson'
  | 'dining'
  | 'violet'
  | 'fashion'
  | 'tech'
  | 'wholesale'
  | 'gold'
  | 'other';

export interface ColorThemeOption {
  id: ColorThemeId;
  label: string;
  subtitle: string;
  primaryHex: string;
  accentHex: string;
  topbarHex: string;
  softHex: string;
}

export const COLOR_THEME_STORAGE_KEY = 'insight_color_theme';

export const COLOR_THEME_OPTIONS: ColorThemeOption[] = [
  {
    id: 'auto',
    label: 'Auto (Industry)',
    subtitle: 'Matches active business',
    primaryHex: '#1565C0',
    accentHex: '#21B6D7',
    topbarHex: '#102A43',
    softHex: '#EFF6FF',
  },
  {
    id: 'pharmacy',
    label: 'Clinical Blue',
    subtitle: 'Crisp blue & cyan',
    primaryHex: '#1565C0',
    accentHex: '#21B6D7',
    topbarHex: '#102A43',
    softHex: '#EFF6FF',
  },
  {
    id: 'emerald',
    label: 'Emerald',
    subtitle: 'Fresh green & forest',
    primaryHex: '#047857',
    accentHex: '#10B981',
    topbarHex: '#064E3B',
    softHex: '#ECFDF5',
  },
  {
    id: 'wholesale',
    label: 'Ocean Teal',
    subtitle: 'Deep teal & mint',
    primaryHex: '#0F766E',
    accentHex: '#14B8A6',
    topbarHex: '#134E4A',
    softHex: '#F0FDFA',
  },
  {
    id: 'tech',
    label: 'Electric Sky',
    subtitle: 'Sky blue & bright cyan',
    primaryHex: '#0369A1',
    accentHex: '#06B6D4',
    topbarHex: '#0C4A6E',
    softHex: '#F0F9FF',
  },
  {
    id: 'fashion',
    label: 'Indigo',
    subtitle: 'Midnight indigo & iris',
    primaryHex: '#4338CA',
    accentHex: '#6366F1',
    topbarHex: '#1E1B4B',
    softHex: '#EEF2FF',
  },
  {
    id: 'violet',
    label: 'Royal Violet',
    subtitle: 'Deep purple & lavender',
    primaryHex: '#6D28D9',
    accentHex: '#8B5CF6',
    topbarHex: '#2E1065',
    softHex: '#F5F3FF',
  },
  {
    id: 'beauty',
    label: 'Velvet Rose',
    subtitle: 'Berry pink & plum',
    primaryHex: '#BE185D',
    accentHex: '#EC4899',
    topbarHex: '#3B0764',
    softHex: '#FDF2F8',
  },
  {
    id: 'crimson',
    label: 'Crimson',
    subtitle: 'Bold ruby & charcoal',
    primaryHex: '#B91C1C',
    accentHex: '#EF4444',
    topbarHex: '#450A0A',
    softHex: '#FEF2F2',
  },
  {
    id: 'dining',
    label: 'Terracotta',
    subtitle: 'Warm orange & espresso',
    primaryHex: '#C2410C',
    accentHex: '#F97316',
    topbarHex: '#27150F',
    softHex: '#FFF7ED',
  },
  {
    id: 'hardware',
    label: 'Amber',
    subtitle: 'Industrial amber & slate',
    primaryHex: '#B45309',
    accentHex: '#F59E0B',
    topbarHex: '#1E293B',
    softHex: '#FFFBEB',
  },
  {
    id: 'gold',
    label: 'Savanna Gold',
    subtitle: 'Warm bronze & obsidian',
    primaryHex: '#A16207',
    accentHex: '#EAB308',
    topbarHex: '#292014',
    softHex: '#FEFCE8',
  },
  {
    id: 'other',
    label: 'Graphite',
    subtitle: 'Minimal slate & steel',
    primaryHex: '#334155',
    accentHex: '#64748B',
    topbarHex: '#0F172A',
    softHex: '#F1F5F9',
  },
];

const VALID_THEME_IDS = new Set<string>(COLOR_THEME_OPTIONS.map((t) => t.id));

export function isValidColorThemeId(value: string | null | undefined): value is ColorThemeId {
  return Boolean(value && VALID_THEME_IDS.has(value));
}

export function resolveActiveThemeKey(
  selectedTheme: ColorThemeId,
  activeIndustryId: IndustryId
): Exclude<ColorThemeId, 'auto'> {
  if (selectedTheme !== 'auto') {
    return selectedTheme;
  }
  if (activeIndustryId === 'mart') return 'emerald';
  return activeIndustryId;
}

export function getColorThemeOption(id: ColorThemeId): ColorThemeOption {
  return COLOR_THEME_OPTIONS.find((t) => t.id === id) || COLOR_THEME_OPTIONS[0];
}
