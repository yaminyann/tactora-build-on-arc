// Turns on the logo splash before the app loads: only for the first visit to the landing page in a tab, and never when the
// device or Settings > Motion asks for less motion. A separate file because the page's security policy allows no inline script.
try {
  if (location.pathname === '/' && !sessionStorage.getItem('tactora-splash') && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    var saved = JSON.parse(localStorage.getItem('lumarc-settings-v2') || '{}')
    if (!saved.motion || saved.motion === 'full') document.documentElement.classList.add('splash')
  }
} catch {
  // Storage can be unavailable (private windows): then there is simply no splash.
}
