import autoprefixer from 'autoprefixer'
import tailwindcss from 'tailwindcss'

// The Agent panel sits beside the page on wide screens and takes this much of it (src/lib/dock.ts has the same number).
const DOCK_WIDTH = 360
const MIN_WIDTH = /^\(min-width:\s*(\d+)px\)$/
const PSEUDO_ELEMENT = /(?<!\\)(::[a-zA-Z-]+|:(?:before|after|first-line|first-letter)(?![a-zA-Z-]))/

/** Adds a condition on <html> to a selector without changing its specificity, ahead of any pseudo-element. */
export function scopeSelector(selector, root) {
  const condition = selector === 'html' || selector === ':root' ? `:where(${root})` : `:where(${root} *)`
  const at = selector.search(PSEUDO_ELEMENT)
  return at < 0 ? selector + condition : selector.slice(0, at) + condition + selector.slice(at)
}

/**
 * Media queries only see the window, not the room left beside the panel. So every rule for a screen wider than 1024px is split:
 * without the panel it applies as written, and with it (html[data-dock]) only DOCK_WIDTH later. A 1536px window with the panel
 * open then lays out like an 1176px one. The order of the rules stays, so the cascade is unchanged.
 */
export function dockPlugin() {
  return {
    postcssPlugin: 'tactora-dock',
    OnceExit(css) {
      const wide = []
      css.walkAtRules('media', (at) => {
        const m = MIN_WIDTH.exec(at.params.trim())
        if (m && Number(m[1]) > 1024) wide.push([at, Number(m[1])])
      })
      const scope = (at, root) =>
        at.walkRules((rule) => {
          if (rule.parent?.type === 'atrule' && /keyframes$/i.test(rule.parent.name)) return
          rule.selectors = rule.selectors.map((s) => scopeSelector(s, root))
        })
      for (const [at, px] of wide) {
        const beside = at.clone({ params: `(min-width: ${px + DOCK_WIDTH}px)` })
        scope(at, 'html:not([data-dock])')
        scope(beside, 'html[data-dock]')
        at.after(beside)
      }
    },
  }
}
dockPlugin.postcss = true

export default { plugins: [tailwindcss, dockPlugin(), autoprefixer] }
