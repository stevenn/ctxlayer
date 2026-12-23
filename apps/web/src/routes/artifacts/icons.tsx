import type { ReactNode } from 'react'

/** Line icons for the bar over a hosted page and its comments. Decorative. */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export const CommentIcon = () => (
  <Icon>
    <path d="M4.5 3.5h11a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5H9.5L6 17v-3H4.5A1.5 1.5 0 0 1 3 12.5V5a1.5 1.5 0 0 1 1.5-1.5Z" />
  </Icon>
)
export const ShareIcon = () => (
  <Icon>
    <circle cx="8" cy="7" r="3" />
    <path d="M2.5 16.5c.6-3 2.7-4.5 5.5-4.5 1.2 0 2.2.25 3.1.75M15 11v6M12 14h6" />
  </Icon>
)
export const MoreIcon = () => (
  <Icon>
    <path strokeWidth={2.5} d="M4.5 10h.01M10 10h.01M15.5 10h.01" />
  </Icon>
)
export const CloseIcon = () => (
  <Icon>
    <path d="m5 5 10 10M15 5 5 15" />
  </Icon>
)
export const CheckIcon = () => (
  <Icon>
    <path d="m4 10.5 4 4 8-9" />
  </Icon>
)
export const ReopenIcon = () => (
  <Icon>
    <path d="M4 5v4h4M4.5 9A6 6 0 1 1 5 13" />
  </Icon>
)
