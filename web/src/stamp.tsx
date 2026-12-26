import { useId } from 'react'

export function Stamp({ word = 'PAKKA', under, tone = 'good', size = 150, land = false }: { word?: string; under?: string; tone?: 'good' | 'bad'; size?: number; land?: boolean }) {
  const id = useId()
  const height = under ? 112 : 88
  return (
    <svg className={`stamp ${tone}${land ? ' land' : ''}`} viewBox={`0 0 220 ${height}`} width={size} height={(size * height) / 220} role="img" aria-label={under ? `${word}, ${under}` : word}>
      <filter id={id} x="-5%" y="-10%" width="110%" height="120%">
        <feTurbulence type="fractalNoise" baseFrequency="0.09" numOctaves="3" seed="4" result="grain" />
        <feDisplacementMap in="SourceGraphic" in2="grain" scale="3.2" result="rough" />
        <feTurbulence type="fractalNoise" baseFrequency="0.7" numOctaves="2" seed="9" />
        <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -7 5.1" result="holes" />
        <feComposite in="rough" in2="holes" operator="in" />
      </filter>
      <g filter={`url(#${id})`}>
        <rect x="6" y="6" width="208" height={height - 12} rx="14" fill="none" stroke="currentColor" strokeWidth="7" />
        <rect x="16" y="16" width="188" height={height - 32} rx="7" fill="none" stroke="currentColor" strokeWidth="2" />
        <text x="110" y={under ? 61 : 62} textAnchor="middle" fill="currentColor" className="stamp-word" textLength="162" lengthAdjust="spacingAndGlyphs">{word}</text>
        {under && <text x="110" y="86" textAnchor="middle" fill="currentColor" className="stamp-under">{under}</text>}
      </g>
    </svg>
  )
}
