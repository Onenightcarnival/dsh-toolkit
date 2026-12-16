/** Line icons of the Evolve surfaces: 16-unit grid, current colour, decorative. */
import type { ReactElement, ReactNode } from 'react'

function Icon({ children, size = 16 }: { children: ReactNode; size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

/** A skill: a page with lines. */
export const SkillIcon = (): ReactElement => (
  <Icon>
    <path d="M4.5 2.5h5l2.5 2.5v8.5h-7.5z" />
    <path d="M9.5 2.5V5H12" />
    <path d="M6.5 8h3.5M6.5 10.5h3.5" />
  </Icon>
)

/** A plugin: a block with a connector. */
export const PluginIcon = (): ReactElement => (
  <Icon>
    <path d="M3 6.5h2.2a1.6 1.6 0 1 1 3.1 0h2.2v2.2a1.6 1.6 0 1 0 0 3.1V13.5H3z" />
  </Icon>
)

export const ChevronIcon = (): ReactElement => <Icon size={14}><path d="M6 3.5 10.5 8 6 12.5" /></Icon>

export const BackIcon = (): ReactElement => <Icon><path d="M9.5 3.5 5 8l4.5 4.5" /></Icon>

export const MoreIcon = (): ReactElement => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <circle cx="3.5" cy="8" r="1.2" />
    <circle cx="8" cy="8" r="1.2" />
    <circle cx="12.5" cy="8" r="1.2" />
  </svg>
)

export const CheckIcon = (): ReactElement => <Icon size={12}><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></Icon>

export const CrossIcon = (): ReactElement => <Icon size={12}><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></Icon>

export const ClockIcon = (): ReactElement => (
  <Icon size={12}>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 5v3.2l2 1.3" />
  </Icon>
)

export const SkipIcon = (): ReactElement => <Icon size={12}><path d="M4 8h8" /></Icon>

/** The Evolve mark: a branch that rejoins. */
export const BranchIcon = ({ size = 16, className, color }: { size?: number; className?: string; color?: string }): ReactElement => (
  <svg width={size} height={size} className={className} color={color} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="5" cy="4" r="1.8" />
    <circle cx="5" cy="14" r="1.8" />
    <circle cx="13" cy="6.5" r="1.8" />
    <path d="M5 5.8v6.4" />
    <path d="M13 8.3c0 2.6-3 2.4-5.6 3.2" />
  </svg>
)
