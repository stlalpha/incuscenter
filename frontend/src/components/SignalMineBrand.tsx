import React from 'react';

interface SignalMineBrandProps {
  size?: number;
  label?: string;
}

export const SignalMineBrand: React.FC<SignalMineBrandProps> = ({ size = 24, label = 'IncusCenter' }) => {
  const gradId = `sm-brand-grad-${size}`;
  return (
    <span className="inline-flex items-center gap-2.5">
      <svg viewBox="0 0 28 28" width={size} height={size} className="shrink-0" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#FF7705" />
            <stop offset="50%" stopColor="#FF3C4B" />
            <stop offset="100%" stopColor="#FF0090" />
          </linearGradient>
        </defs>
        <rect
          width="28"
          height="28"
          rx="7"
          fill={`url(#${gradId})`}
          fillOpacity="0.16"
          stroke={`url(#${gradId})`}
          strokeWidth="1.2"
        />
        <path
          d="M17.8 9.2c-1.1-1.3-3.1-1.7-5-1.1-2 .6-3.1 2.2-2.7 3.8.4 1.5 2 2.2 4.1 2.6 2.3.5 4.2 1.2 4.6 3 .5 2.1-1.2 4.2-3.9 4.7-2.2.4-4.5-.2-5.7-1.6"
          fill="none"
          stroke={`url(#${gradId})`}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      </svg>
      {label && (
        <span className="font-semibold tracking-tight text-[15px]" style={{ fontFamily: 'var(--sm-font-heading)' }}>
          {label}
        </span>
      )}
    </span>
  );
};
