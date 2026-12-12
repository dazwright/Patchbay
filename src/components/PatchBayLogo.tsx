/**
 * @fileoverview Vector SVG emblem for PatchBay: four circular patch-panel jack
 * nodes linked by sky-blue and phosphor-emerald bus signal traces.
 */

import React from 'react';

interface PatchBayLogoProps {
  className?: string;
}

export const PatchBayLogo: React.FC<PatchBayLogoProps> = ({ className = 'w-7 h-7' }) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 40 40"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="1"
        y="1"
        width="38"
        height="38"
        rx="6"
        fill="#0A131F"
        stroke="rgba(14, 165, 233, 0.35)"
        strokeWidth="1.25"
      />
      {/* Signal routing traces */}
      <path d="M12 12H28" stroke="#38BDF8" strokeWidth="2" strokeLinecap="round" />
      <path
        d="M12 12L17 20H23L28 28"
        stroke="#38BDF8"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12 28H17L23 20"
        stroke="#34D399"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M28 12V28"
        stroke="#0EA5E9"
        strokeOpacity="0.55"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      {/* Four circular jack nodes */}
      <circle cx="12" cy="12" r="4.2" fill="#070D14" stroke="#38BDF8" strokeWidth="1.75" />
      <circle cx="12" cy="12" r="1.4" fill="#38BDF8" />

      <circle cx="28" cy="12" r="4.2" fill="#070D14" stroke="#38BDF8" strokeWidth="1.75" />
      <circle cx="28" cy="12" r="1.4" fill="#38BDF8" />

      <circle cx="12" cy="28" r="4.2" fill="#070D14" stroke="#34D399" strokeWidth="1.75" />
      <circle cx="12" cy="28" r="1.4" fill="#34D399" />

      <circle cx="28" cy="28" r="4.2" fill="#070D14" stroke="#38BDF8" strokeWidth="1.75" />
      <circle cx="28" cy="28" r="1.4" fill="#FBBF24" />
    </svg>
  );
};
