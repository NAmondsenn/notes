// Apply saved appearance choices before first paint, to avoid a flash.
try {
  var root = document.documentElement
  var theme = localStorage.getItem('folio.theme')
  if (theme === '"light"' || theme === '"dark"') root.dataset.theme = JSON.parse(theme)
  var accent = JSON.parse(localStorage.getItem('folio.accent') || 'null')
  // Orange, the icon's colour, became the default: a device still on the old default blue never chose it, so it
  // moves to orange, once. Keep the colours in step with lib/accent.ts.
  if (!localStorage.getItem('notes.orange-first')) {
    if (accent === '#2f5bd7') {
      accent = '#e8590c'
      localStorage.setItem('folio.accent', JSON.stringify(accent))
    }
    localStorage.setItem('notes.orange-first', '1')
  }
  if (typeof accent === 'string' && /^#[0-9a-f]{6}$/i.test(accent)) root.style.setProperty('--accent-base', accent)
} catch (e) {}
