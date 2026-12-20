import { config } from '@fortawesome/fontawesome-svg-core'
import '@fortawesome/fontawesome-svg-core/styles.css'

/*
 * Font Awesome Free (the npm packages @fortawesome/*, bundled, no CDN and no kit script). Icons are imported one by one
 * from the icon packages, so only the ones used end up in the bundle. The stylesheet is imported here instead of being
 * injected at run time, which keeps the page's Content-Security-Policy plain.
 *
 * Size an icon with the font size of its parent (`text-sm`): the icon is 1em tall. Icons are decoration next to a text
 * label; a control that has only an icon needs an aria-label on the control itself.
 */
config.autoAddCss = false

export { FontAwesomeIcon as Icon } from '@fortawesome/react-fontawesome'
