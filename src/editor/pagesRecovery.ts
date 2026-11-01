/**
 * The last line of defence for pages view. Whatever goes wrong in laying out a note, the note
 * has to open. A marker is left just before a layout starts and taken away when it has settled,
 * so finding one at startup means the page never got that far, and the view starts off.
 */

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

export function markPagesTrying() {
  write(() => localStorage.setItem(TRYING, '1'))
}

export function clearPagesTrying() {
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
