/**
 * Whether this page is the signed-out demo. Kept in a file of its own, with no imports, so that the parts that must
 * behave differently in the demo (storage, sync, remembered choices) can ask without pulling in each other.
 */
let on = false

export function inDemo(): boolean {
  return on
}

export function enterDemo(): void {
  on = true
}
