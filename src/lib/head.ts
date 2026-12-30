import { useEffect } from 'react'
import { absoluteUrl, metaTags, seoFor, structuredData, type PageSeo } from '@/content/seo'
import { usePath } from './route'

function headElement<T extends HTMLElement>(selector: string, create: () => T): T {
  const found = document.head.querySelector<T>(selector)
  if (found) return found
  const made = create()
  document.head.appendChild(made)
  return made
}

/** Writes a page's title, description, canonical address, social tags and structured data into <head>. */
export function applyHead(p: PageSeo): void {
  document.title = p.title
  for (const { attr, key, content } of metaTags(p)) {
    const selector = `meta[${attr}="${key}"]`
    if (content === null) {
      document.head.querySelector(selector)?.remove()
      continue
    }
    const meta = headElement(selector, () => {
      const el = document.createElement('meta')
      el.setAttribute(attr, key)
      return el
    })
    meta.content = content
  }
  const canonical = headElement('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' }))
  canonical.href = absoluteUrl(p.path)
  const data = headElement('#structured-data', () => Object.assign(document.createElement('script'), { type: 'application/ld+json', id: 'structured-data' }))
  data.textContent = structuredData(p)
}

/** Keeps <head> in step with the address, for people moving between pages without a reload. */
export function useHead(): void {
  const path = usePath()
  useEffect(() => {
    applyHead(seoFor(path))
  }, [path])
}
