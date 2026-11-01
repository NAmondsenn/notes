import { sheetGrid } from './pagination'

/**
 * Printing pages view. Paper has no space between sheets, so the same chain goes on a grid
 * with no gap, and with margins of nothing on the paper: the margins are bands of the chain
 * itself. Every page break then falls in a blank band, and what is on each sheet stays there.
 * Real A4 is 1122.52 px tall, which sheets only round up to on screen.
 */
export const paperGrid = sheetGrid({ height: 1122.52, gap: 0 })

const RULE_ID = 'pages-print'

/** Set the page up for paper. `head` is the height of the title area, which has to stay as it is on screen. */
export function enterPrint(page: HTMLElement, head: number) {
  document.documentElement.classList.add('pages-printing')
  page.style.setProperty('--pages-head', `${head}px`)
  const rule = document.createElement('style')
  rule.id = RULE_ID
  // A rule of its own, because @page can't depend on a class and print with the view off must not change.
  rule.textContent = '@media print { @page { size: A4; margin: 0; } }'
  document.head.append(rule)
}

export function leavePrint(page: HTMLElement) {
  document.documentElement.classList.remove('pages-printing')
  page.style.removeProperty('--pages-head')
  document.getElementById(RULE_ID)?.remove()
}
