/**
 * What crawlers and link previews read without running the app, written as part of `vite build` (vite.config.ts):
 *
 *   index.html             the landing page, with its head and a short <noscript> summary
 *   <address>/index.html   the same app with that address's title, description, canonical, social tags and structured data
 *   404.html               the app for an address that is no page, marked noindex (nginx answers it with a 404)
 *   sitemap.xml            every indexable address with the day its content last changed
 *   llms-full.txt          the docs as one text file, for AI assistants
 *
 * Words come from src/content/seo.ts, docs.ts and news.ts. The dev server fills the head of whichever address is asked for.
 * VITE_GSC_VERIFICATION and VITE_BING_VERIFICATION add the search consoles' ownership tags at build time; the web image can
 * also add them when it starts (deploy/42-search-verification.sh).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Plugin, ResolvedConfig, Rollup } from 'vite'
import { DOCS } from '../../src/content/docs'
import { BUILTIN_NEWS, type NewsKind } from '../../src/content/news'
import { absoluteUrl, metaTags, NOT_FOUND, PAGES, seoFor, SITE_URL, structuredData, type PageSeo } from '../../src/content/seo'

/** The code each address needs first, so the browser fetches it along with the app instead of after it has started. */
const PAGE_MODULES: Record<string, string> = {
  '/': 'src/components/Landing.tsx',
  '/markets': 'src/components/Markets.tsx',
  '/trade': 'src/components/Terminal.tsx',
  '/agent': 'src/components/agent/AgentHost.tsx',
  '/bridge': 'src/components/Bridge.tsx',
  '/dashboard': 'src/components/Dashboard.tsx',
  '/admin': 'src/components/AdminGate.tsx',
  '/brand-kit': 'src/components/brandkit/BrandKit.tsx',
  '/docs': 'src/components/content/Docs.tsx',
  '/api-reference': 'src/components/content/ApiReference.tsx',
  '/changelog': 'src/components/content/Changelog.tsx',
  '/announcements': 'src/components/content/Announcements.tsx',
}

const VERIFICATION = [
  ['VITE_GSC_VERIFICATION', 'google-site-verification'],
  ['VITE_BING_VERIFICATION', 'msvalidate.01'],
] as const

const HEAD_BLOCK = /<!--seo:start-->[\s\S]*?<!--seo:end-->/
const BODY_BLOCK = /<!--seo-body:start-->[\s\S]*?<!--seo-body:end-->/

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function headHtml(p: PageSeo, env: Record<string, unknown> = {}): string {
  const lines = [
    `<title>${esc(p.title)}</title>`,
    ...metaTags(p).flatMap((t) => (t.content === null ? [] : [`<meta ${t.attr}="${t.key}" content="${esc(t.content)}" />`])),
  ]
  if (p !== NOT_FOUND) {
    lines.push(`<link rel="canonical" href="${absoluteUrl(p.path)}" />`)
    lines.push(`<script type="application/ld+json" id="structured-data">${structuredData(p)}</script>`)
  }
  if (p.path === '/') {
    for (const [name, meta] of VERIFICATION) {
      const value = env[name]
      const token = typeof value === 'string' ? value.trim() : ''
      if (/^[A-Za-z0-9_-]{8,128}$/.test(token)) lines.push(`<meta name="${meta}" content="${token}" />`)
    }
  }
  return ['<!--seo:start-->', ...lines, '<!--seo:end-->'].join('\n    ')
}

const inline = (s: string): string =>
  esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+|\/[^)\s]*)\)/g, '<a href="$2">$1</a>')

const cells = (row: string): string[] => row.replace(/^\||\|\s*$/g, '').split('|').map((c) => c.trim())

/** The small Markdown the docs use (see components/content/DocText.tsx) as plain HTML. */
export function markdownHtml(md: string): string {
  const lines = md.split('\n')
  const out: string[] = []
  let i = 0
  const take = (match: RegExp): string[] => {
    const found: string[] = []
    while (i < lines.length && match.test(lines[i])) found.push(lines[i++].replace(match, ''))
    return found
  }
  while (i < lines.length) {
    const line = lines[i]
    const heading = /^(#{2,3}) (.*)$/.exec(line)
    if (line.startsWith('```')) {
      i++
      const code: string[] = []
      while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++])
      i++
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`)
    } else if (heading) {
      const level = heading[1].length
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      i++
    } else if (line.startsWith('|')) {
      const rows = take(/^(?=\|)/).filter((r) => !/^\|[\s:|-]+$/.test(r))
      const [head = '', ...body] = rows
      out.push(
        `<table><tr>${cells(head).map((c) => `<th>${inline(c)}</th>`).join('')}</tr>${body.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table>`,
      )
    } else if (/^- /.test(line)) {
      out.push(`<ul>${take(/^- /).map((t) => `<li>${inline(t)}</li>`).join('')}</ul>`)
    } else if (/^\d+\. /.test(line)) {
      out.push(`<ol>${take(/^\d+\. /).map((t) => `<li>${inline(t)}</li>`).join('')}</ol>`)
    } else if (line.startsWith('> ')) {
      out.push(`<blockquote>${inline(take(/^> /).join(' '))}</blockquote>`)
    } else if (!line.trim()) {
      i++
    } else {
      const text = [line]
      i++
      while (i < lines.length && lines[i].trim() && !/^(#{2,3} |- |\d+\. |\||> |```)/.test(lines[i])) text.push(lines[i++])
      out.push(`<p>${inline(text.join(' '))}</p>`)
    }
  }
  return out.join('\n')
}

/** The list under "## What you can do" on the Getting started page: the landing page's plain summary. */
const whatYouCanDo = (): string => /## What you can do\n([\s\S]*?)\n## /.exec(DOCS[0]?.body ?? '')?.[1]?.trim() ?? ''

/** Shown only to readers that do not run scripts (many AI crawlers among them); people with JavaScript never see it. */
export function bodyHtml(p: PageSeo): string {
  const parts = [`<h1>${esc(p.heading)}</h1>`, `<p>${esc(p.description)}</p>`]
  const doc = DOCS.find((d) => p.path === `/docs/${d.slug}`)
  if (doc) parts.push(markdownHtml(doc.body))
  if (p.path === '/') parts.push(markdownHtml(whatYouCanDo()))
  if (p.path === '/docs') parts.push(`<ul>${DOCS.map((d) => `<li><a href="/docs/${d.slug}">${esc(d.title)}</a>: ${esc(d.summary)}</li>`).join('')}</ul>`)
  const links = PAGES.filter((q) => q.index && !q.path.startsWith('/docs/')).map((q) => `<li><a href="${q.path}">${esc(q.path === '/' ? 'Tactora home' : q.heading)}</a></li>`)
  parts.push(`<nav aria-label="Pages"><ul>${links.join('')}</ul></nav>`)
  return `<!--seo-body:start-->\n    <noscript>\n      <main>\n${parts.join('\n')}\n      </main>\n    </noscript>\n    <!--seo-body:end-->`
}

const newestNews = (kind: NewsKind): string | undefined =>
  BUILTIN_NEWS.filter((n) => n.kind === kind && n.published)
    .map((n) => n.date)
    .sort()
    .pop()

export function sitemapXml(): string {
  const news: Record<string, string | undefined> = { '/changelog': newestNews('changelog'), '/announcements': newestNews('announcement') }
  const urls = PAGES.filter((p) => p.index).map((p) => {
    const lastmod = [p.updated, news[p.path]].filter((d): d is string => Boolean(d)).sort().pop()
    return `  <url><loc>${absoluteUrl(p.path)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
}

/** The docs as one Markdown file (llmstxt.org), headings one level down and links made absolute. */
export function llmsFull(): string {
  const docs = DOCS.map((d) => {
    let fenced = false
    const body = d.body
      .split('\n')
      .map((l) => {
        if (l.startsWith('```')) fenced = !fenced
        return !fenced && /^##/.test(l) ? `#${l}` : l
      })
      .join('\n')
      .replace(/\]\(\//g, `](${SITE_URL}/`)
    return `## ${d.title}\n\nAddress: ${SITE_URL}/docs/${d.slug}\n\n${body}`
  })
  return `# Tactora documentation\n\n> ${seoFor('/').description}\n\n${docs.join('\n\n')}\n`
}

/** The chunks a page's module needs that the built page does not already load. */
function preloadLinks(bundle: Rollup.OutputBundle, module: string, html: string): string {
  const wanted = new Set<string>()
  const visit = (name: string) => {
    const chunk = bundle[name]
    if (!chunk || chunk.type !== 'chunk' || wanted.has(name)) return
    wanted.add(name)
    chunk.imports.forEach(visit)
  }
  for (const chunk of Object.values(bundle)) if (chunk.type === 'chunk' && chunk.moduleIds.some((id) => id.replace(/\\/g, '/').endsWith(`/${module}`))) visit(chunk.fileName)
  return [...wanted]
    .filter((f) => !html.includes(f))
    .map((f) => `<link rel="modulepreload" crossorigin href="/${f}" />`)
    .join('\n    ')
}

export function seoPages(): Plugin {
  let config: ResolvedConfig
  return {
    name: 'tactora-seo-pages',
    configResolved(resolved) {
      config = resolved
      const untitled = DOCS.filter((d) => !PAGES.some((p) => p.path === `/docs/${d.slug}` && p.heading === d.title))
      if (untitled.length > 0) throw new Error(`src/content/seo.ts needs an entry for these docs pages: ${untitled.map((d) => d.slug).join(', ')}`)
    },
    transformIndexHtml(html, ctx) {
      const p = config.command === 'build' ? PAGES[0] : seoFor(ctx.originalUrl ?? '/')
      return html.replace('<!--seo-head-->', () => headHtml(p, config.env)).replace('<!--seo-body-->', () => bodyHtml(p))
    },
    writeBundle(options, bundle) {
      if (config.command !== 'build' || !options.dir || !bundle['index.html']) return
      const out = options.dir
      const home = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
      if (!HEAD_BLOCK.test(home) || !BODY_BLOCK.test(home)) throw new Error('index.html lost its <!--seo-head--> or <!--seo-body--> place')
      const write = (file: string, content: string) => {
        fs.mkdirSync(path.dirname(path.join(out, file)), { recursive: true })
        fs.writeFileSync(path.join(out, file), content)
      }
      const variant = (p: PageSeo) => home.replace(HEAD_BLOCK, () => headHtml(p, config.env)).replace(BODY_BLOCK, () => bodyHtml(p))
      for (const p of PAGES) {
        const html = variant(p)
        const module = PAGE_MODULES[p.path.startsWith('/docs/') ? '/docs' : p.path]
        const links = module ? preloadLinks(bundle, module, html) : ''
        write(path.join(p.path.slice(1), 'index.html'), links ? html.replace('</head>', () => `  ${links}\n  </head>`) : html)
      }
      write('404.html', variant(NOT_FOUND))
      write('sitemap.xml', sitemapXml())
      write('llms-full.txt', llmsFull())
    },
  }
}
