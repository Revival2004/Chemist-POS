import React from 'react';
import { sanitizeProductPhotoUrl } from '../lib/clinical';

interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  logoUrl?: string;
  alt?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ size = 'md', logoUrl, alt = 'Store logo' }) => {
  const boxClass =
    size === 'lg' ? 'w-12 h-12 rounded-2xl' : size === 'sm' ? 'w-8 h-8 rounded-lg' : 'w-9 h-9 rounded-xl';
  const svgClass = size === 'lg' ? 'w-8 h-8' : size === 'sm' ? 'w-5 h-5' : 'w-6 h-6';
  const safeLogo = sanitizeProductPhotoUrl(logoUrl);

  if (safeLogo) {
    return (
      <div
        className={`${boxClass} overflow-hidden shrink-0 shadow-sm border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800`}
      >
        <img src={safeLogo} alt={alt} className="w-full h-full object-cover" />
      </div>
    );
  }

  return (
    <div
      className={`${boxClass} bg-gradient-to-br from-blue-600 to-blue-900 text-white flex items-center justify-center shrink-0 shadow-sm border border-blue-500/30`}
      aria-hidden="true"
    >
      {/* Bespoke Blue Cross with Stethoscope draped across the upper-right arm */}
      <svg viewBox="0 0 36 36" fill="none" className={svgClass}>
        {/* Medical Cross Silhouette */}
        <path
          d="M13.5 5.5C13.5 4.67157 14.1716 4 15 4H21C21.8284 4 22.5 4.67157 22.5 5.5V13.5H30.5C31.3284 13.5 32 14.1716 32 15V21C32 21.8284 31.3284 22.5 30.5 22.5H22.5V30.5C22.5 31.3284 21.8284 32 21 32H15C14.1716 32 13.5 31.3284 13.5 30.5V22.5H5.5C4.67157 22.5 4 21.8284 4 21V15C4 14.1716 4.67157 13.5 5.5 13.5H13.5V5.5Z"
          fill="white"
          fillOpacity="0.96"
        />
        {/* Stethoscope Earpiece Y-tube draped over top-right cross arm */}
        <path
          d="M19.5 6.5C19.5 4.2 21.3 2.5 23.6 2.5C25.9 2.5 27.5 4.2 27.5 6.5V9.5C27.5 12.2 25.4 14.2 22.8 14.2"
          stroke="#1E3A8A"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        {/* Earpiece tips */}
        <circle cx="19.5" cy="7.2" r="1.2" fill="#1D4ED8" />
        <circle cx="27.5" cy="7.2" r="1.2" fill="#1D4ED8" />
        {/* Flexible stethoscope tubing curving down across the cross */}
        <path
          d="M22.8 14.2C20 14.2 18 16.3 18 19.2V22.8C18 25.5 15.8 27.3 13.3 27.3C10.9 27.3 9.2 25.6 9.2 23.3V21.5"
          stroke="#1E3A8A"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        {/* Diaphragm Chestpiece */}
        <circle cx="9.2" cy="19.2" r="2.7" fill="#3B82F6" stroke="#1E3A8A" strokeWidth="1.6" />
        <circle cx="9.2" cy="19.2" r="0.9" fill="#FFFFFF" />
      </svg>
    </div>
  );
};
