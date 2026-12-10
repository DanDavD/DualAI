import React, { useId } from 'react'

interface DualAiLogoMarkProps {
  className?: string
}

/**
 * Official DualAI Dual-Channel "D" + 3-Bar Acoustic Pulse Emblem
 */
export const DualAiLogoMark: React.FC<DualAiLogoMarkProps> = ({ className = 'h-5 w-5' }) => {
  const uid = useId().replace(/:/g, '')
  const bgId = `dualai-bg-${uid}`
  const blueId = `dualai-blue-${uid}`
  const amberId = `dualai-amber-${uid}`

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="4" y1="4" x2="60" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1B2030" />
          <stop offset="50%" stopColor="#0E1017" />
          <stop offset="100%" stopColor="#07080C" />
        </linearGradient>
        <linearGradient id={blueId} x1="18" y1="46" x2="46" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0062E6" />
          <stop offset="50%" stopColor="#0A84FF" />
          <stop offset="100%" stopColor="#7DD3FC" />
        </linearGradient>
        <linearGradient id={amberId} x1="48" y1="34" x2="24" y2="49" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FDE047" />
          <stop offset="45%" stopColor="#FF9F0A" />
          <stop offset="100%" stopColor="#EA580C" />
        </linearGradient>
      </defs>

      <rect x="2" y="2" width="60" height="60" rx="14" fill={`url(#${bgId})`} />
      <rect
        x="2.75"
        y="2.75"
        width="58.5"
        height="58.5"
        rx="13.25"
        stroke="rgba(255,255,255,0.18)"
        strokeWidth="1.5"
      />

      {/* Source Channel Arc (Electric Steel Blue) */}
      <path
        d="M 19.5 43.5 L 19.5 20.5 C 19.5 17.8 21.5 16 24.5 16 L 31.2 16 C 39.4 16 45.5 20.6 46.9 27.8"
        stroke={`url(#${blueId})`}
        strokeWidth="5.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Target Channel Arc (Interpreter Amber) */}
      <path
        d="M 46.9 35.8 C 45.4 43 39.2 48 31.2 48 L 27 48"
        stroke={`url(#${amberId})`}
        strokeWidth="5.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* 3-Bar Live Acoustic Pulse Core */}
      <rect x="26.2" y="27.5" width="2.8" height="9" rx="1.4" fill="#38BDF8" />
      <rect x="31.1" y="24" width="2.8" height="16" rx="1.4" fill="#FFFFFF" />
      <rect x="36" y="27.5" width="2.8" height="9" rx="1.4" fill="#FBBF24" />
    </svg>
  )
}
