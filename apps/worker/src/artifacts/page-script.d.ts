/** Types for page-script.js, which is plain JavaScript because it runs in the page. */
export function pageScript(limits: {
  version: number
  quoteMax: number
  contextMax: number
  valueMax: number
  keyMax: number
  changesPerMinute: number
  standalone: boolean
}): void
