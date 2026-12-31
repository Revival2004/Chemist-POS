import React from 'react';
import { sanitizeProductPhotoUrl } from '../lib/clinical';
import { IndustryId, resolveIndustryDefinition } from '../lib/industryRegistry';

interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  logoUrl?: string;
  alt?: string;
  industryId?: IndustryId;
}

/**
 * Consistent universal POS mark: an upside-down illuminating light bulb
 * (hanging screw socket on top, glowing bulb dome pointing downward with light rays).
 */
export const UpsideDownBulbSvg: React.FC<{ className?: string }> = ({ className = 'w-6 h-6' }) => (
  <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
    {/* Top pendant wire & screw socket cap */}
    <path d="M20 2.5V6.5" stroke="#FDE68A" strokeWidth="2.2" strokeLinecap="round" />
    <rect x="15.5" y="6.5" width="9" height="4.2" rx="1.6" fill="#E2E8F0" />
    <path d="M16.2 12.2H23.8" stroke="#CBD5E1" strokeWidth="1.9" strokeLinecap="round" />
    {/* Soft warm outer glow */}
    <circle cx="20" cy="21" r="10.2" fill="#FEF08A" fillOpacity="0.28" />
    {/* Upside-down bulb glass dome (neck at top, rounded dome pointing down) */}
    <path
      d="M16 12.8H24L24.7 15.8C27 17.4 28.4 20 28.2 22.8C27.9 27 24.4 30.2 20 30.2C15.6 30.2 12.1 27 11.8 22.8C11.6 20 13 17.4 15.3 15.8L16 12.8Z"
      fill="#FEF08A"
      stroke="#FFFFFF"
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
    {/* Glowing filament inside */}
    <path
      d="M18.2 15.5V19.6L20 22.6L21.8 19.6V15.5"
      stroke="#B45309"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    {/* Illuminating light rays radiating downward & outward */}
    <path d="M20 33.2V37" stroke="#FEF08A" strokeWidth="2.2" strokeLinecap="round" />
    <path d="M11.6 31.2L8.9 33.9" stroke="#FEF08A" strokeWidth="2.1" strokeLinecap="round" />
    <path d="M28.4 31.2L31.1 33.9" stroke="#FEF08A" strokeWidth="2.1" strokeLinecap="round" />
    <path d="M7.6 23.2H4.2" stroke="#FEF08A" strokeWidth="2.1" strokeLinecap="round" />
    <path d="M35.8 23.2H32.4" stroke="#FEF08A" strokeWidth="2.1" strokeLinecap="round" />
  </svg>
);

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'md',
  logoUrl,
  alt = 'POS Logo',
  industryId = 'general',
}) => {
  const boxClass =
    size === 'lg' ? 'w-12 h-12 rounded-2xl' : size === 'sm' ? 'w-8 h-8 rounded-lg' : 'w-9 h-9 rounded-xl';
  const svgClass = size === 'lg' ? 'w-9 h-9' : size === 'sm' ? 'w-6 h-6' : 'w-7 h-7';
  const safeLogo = sanitizeProductPhotoUrl(logoUrl);
  const industry = resolveIndustryDefinition(industryId);

  if (safeLogo) {
    return (
      <div
        className={`${boxClass} overflow-hidden shrink-0 shadow-sm border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 relative`}
      >
        <img src={safeLogo} alt={alt} className="w-full h-full object-cover" />
      </div>
    );
  }

  return (
    <div
      className={`${boxClass} bg-gradient-to-br ${industry.logoGradientClass} text-white flex items-center justify-center shrink-0 shadow-sm border`}
      aria-label={alt}
    >
      <UpsideDownBulbSvg className={svgClass} />
    </div>
  );
};

/**
 * Circular brand emblem featuring the app's upside-down bulb icon inside a
 * glowing crest with "INSIGHT POS" wrapped along the circumference and the
 * "From Deep Insight Softwares" tagline.
 */
export const InsightPosCircularEmblem: React.FC<{ className?: string }> = ({
  className = 'w-56 h-56 sm:w-64 sm:h-64',
}) => (
  <div className="flex flex-col items-center justify-center gap-3 select-none">
    <svg
      viewBox="0 0 280 280"
      className={className}
      role="img"
      aria-label="Insight POS — From Deep Insight Softwares"
    >
      <defs>
        <radialGradient id="insight-emblem-glow" cx="50%" cy="54%" r="48%">
          <stop offset="0%" stopColor="#FEF08A" stopOpacity="0.45" />
          <stop offset="55%" stopColor="#3B82F6" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#0F172A" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="insight-emblem-core" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1D4ED8" />
          <stop offset="100%" stopColor="#0F172A" />
        </linearGradient>
        <linearGradient id="insight-emblem-ring" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#93C5FD" stopOpacity="0.85" />
          <stop offset="50%" stopColor="#FEF08A" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#60A5FA" stopOpacity="0.85" />
        </linearGradient>
        {/* Top arc (left -> top -> right, clockwise) */}
        <path id="insight-pos-top-arc" d="M 42,140 A 98,98 0 1,1 238,140" />
        {/* Bottom arc (left -> bottom -> right, counter-clockwise so text stays upright) */}
        <path id="insight-pos-bottom-arc" d="M 28,140 A 112,112 0 1,0 252,140" />
      </defs>

      {/* Ambient halo & outer framing rings */}
      <circle cx="140" cy="140" r="134" fill="none" stroke="#93C5FD" strokeOpacity="0.16" strokeWidth="1" />
      <circle cx="140" cy="140" r="126" fill="#0F172A" fillOpacity="0.32" stroke="url(#insight-emblem-ring)" strokeWidth="1.5" strokeOpacity="0.7" />
      <circle cx="140" cy="140" r="86" fill="url(#insight-emblem-core)" stroke="url(#insight-emblem-ring)" strokeWidth="2" />
      <circle cx="140" cy="140" r="82" fill="url(#insight-emblem-glow)" />

      {/* Circumference separator dots */}
      <circle cx="36" cy="140" r="3" fill="#FEF08A" opacity="0.9" />
      <circle cx="244" cy="140" r="3" fill="#FEF08A" opacity="0.9" />

      {/* App name wrapped along top circumference */}
      <text
        fill="#FFFFFF"
        fontSize="21"
        fontWeight="800"
        letterSpacing="5.5"
        fontFamily="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
      >
        <textPath href="#insight-pos-top-arc" startOffset="50%" textAnchor="middle">
          INSIGHT POS
        </textPath>
      </text>

      {/* Publisher line wrapped along bottom circumference */}
      <text
        fill="#FEF08A"
        fontSize="11.5"
        fontWeight="700"
        letterSpacing="1.6"
        fontFamily="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
      >
        <textPath href="#insight-pos-bottom-arc" startOffset="50%" textAnchor="middle">
          FROM DEEP INSIGHT SOFTWARES
        </textPath>
      </text>

      {/* Centered upside-down illuminating bulb mark */}
      <g transform="translate(76, 76) scale(3.2)">
        <path d="M20 2.5V6.5" stroke="#FDE68A" strokeWidth="2.2" strokeLinecap="round" />
        <rect x="15.5" y="6.5" width="9" height="4.2" rx="1.6" fill="#E2E8F0" />
        <path d="M16.2 12.2H23.8" stroke="#CBD5E1" strokeWidth="1.9" strokeLinecap="round" />
        <circle cx="20" cy="21" r="10.2" fill="#FEF08A" fillOpacity="0.28" />
        <path
          d="M16 12.8H24L24.7 15.8C27 17.4 28.4 20 28.2 22.8C27.9 27 24.4 30.2 20 30.2C15.6 30.2 12.1 27 11.8 22.8C11.6 20 13 17.4 15.3 15.8L16 12.8Z"
          fill="#FEF08A"
          stroke="#FFFFFF"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="M18.2 15.5V19.6L20 22.6L21.8 19.6V15.5"
          stroke="#B45309"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M20 33.2V37" stroke="#FEF08A" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M11.6 31.2L8.9 33.9" stroke="#FEF08A" strokeWidth="2.1" strokeLinecap="round" />
        <path d="M28.4 31.2L31.1 33.9" stroke="#FEF08A" strokeWidth="2.1" strokeLinecap="round" />
        <path d="M7.6 23.2H4.2" stroke="#FEF08A" strokeWidth="2.1" strokeLinecap="round" />
        <path d="M35.8 23.2H32.4" stroke="#FEF08A" strokeWidth="2.1" strokeLinecap="round" />
      </g>
    </svg>
    <p className="text-xs sm:text-sm font-medium tracking-wide text-blue-100/95">
      From <span className="font-semibold text-amber-200">Deep Insight Softwares</span>
    </p>
  </div>
);

