/*
 * Font Awesome Free brand icons (the npm package, no CDN and no kit script), drawn as plain SVG. Icons are imported one by
 * one, so only the ones used end up in the bundle. Font Awesome's runtime and stylesheet are not used: for these icons the
 * stylesheet only set the size (1em tall, 1.25em wide) and the place on the text line, which the classes below keep.
 *
 * Size an icon with the font size of its parent (`text-sm`): the icon is 1em tall. Icons are decoration next to a text
 * label; a control that has only an icon needs an aria-label on the control itself.
 */
import type { IconDefinition } from '@fortawesome/free-brands-svg-icons'

export function Icon({ icon }: { icon: IconDefinition }) {
  const [width, height, , , path] = icon.icon
  return (
    <svg className="inline-block h-[1em] w-[1.25em] overflow-visible align-[-0.125em]" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path fill="currentColor" d={Array.isArray(path) ? path.join('') : path} />
    </svg>
  )
}
