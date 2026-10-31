// Apply saved appearance choices before first paint, to avoid a flash.
try {
  var root = document.documentElement
  var theme = localStorage.getItem('folio.theme')
  if (theme === '"light"' || theme === '"dark"') root.dataset.theme = JSON.parse(theme)
  var accent = JSON.parse(localStorage.getItem('folio.accent') || 'null')
  if (typeof accent === 'string' && /^#[0-9a-f]{6}$/i.test(accent)) root.style.setProperty('--accent-base', accent)
} catch (e) {}
