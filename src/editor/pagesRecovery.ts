/**
 * The last line of defence for pages view. Whatever goes wrong in laying out a note, the note
 * has to open. A marker is put down just before each round of layout and taken up after it,
 * so finding one at startup means the page froze inside one, and the view starts off.
 */

import { inDemo } from '../lib/demoMode'

const TRYING = 'folio.pages.trying'
const WANTED = 'folio.pages'

let notice = false

const write = (action: () => void) => {
  try {
    action()
  } catch {
    // Storage that refuses only costs the protection, not the note.
  }
}

// The demo keeps nothing on the device, and a marker left by it would only switch off the view for the next real load.
export function markPagesTrying() {
  if (inDemo()) return
  write(() => localStorage.setItem(TRYING, '1'))
}

export function clearPagesTrying() {
  if (inDemo()) return
  write(() => localStorage.removeItem(TRYING))
}

/** Run at startup, before anything is laid out. */
export function recoverPages() {
  write(() => {
    if (localStorage.getItem(TRYING) == null) return
    localStorage.removeItem(TRYING)
    localStorage.setItem(WANTED, 'false')
    notice = true
  })
}

/** Whether there is something to tell him about. Says so once. */
export function takePagesNotice(): boolean {
  const told = notice
  notice = false
  return told
}
