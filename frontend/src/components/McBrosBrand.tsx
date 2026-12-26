import React from 'react';
import mcbrosWordmark from '../assets/mcbros-wordmark.webp';

interface McBrosBrandProps {
  height?: number;
  subtitle?: string;
}

export const McBrosBrand: React.FC<McBrosBrandProps> = ({ height = 22, subtitle = 'iCenter' }) => {
  return (
    <span className="inline-flex items-center gap-2.5">
      <img
        src={mcbrosWordmark}
        alt="MCBROS"
        style={{ height }}
        className="w-auto object-contain select-none drop-shadow-[0_1px_6px_rgba(255,122,26,0.22)]"
      />
      {subtitle && (
        <>
          <span className="h-4 w-px bg-slate-600/60" aria-hidden="true" />
          <span
            className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#22D3EE] font-semibold"
          >
            {subtitle}
          </span>
        </>
      )}
    </span>
  );
};
