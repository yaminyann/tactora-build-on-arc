import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Pager } from '../src/components/Pager'
import { Markdown } from '../src/components/Markdown'

describe('Pager', () => {
  test('shows Previous, Page X of Y and Next, and disables the ends', () => {
    const first = renderToStaticMarkup(<Pager page={1} pages={5} total={93} onPage={() => {}} />)
    expect(first).toContain('Page 1 of 5')
    expect(first).toContain('93')
    expect(first).toMatch(/disabled=""[^>]*>Previous/)
    expect(first).not.toMatch(/disabled=""[^>]*>Next/)
    const last = renderToStaticMarkup(<Pager page={5} pages={5} onPage={() => {}} />)
    expect(last).toMatch(/disabled=""[^>]*>Next/)
    expect(last).not.toMatch(/disabled=""[^>]*>Previous/)
  })
  test('draws nothing for a single page', () => {
    expect(renderToStaticMarkup(<Pager page={1} pages={1} onPage={() => {}} />)).toBe('')
  })
  test('both buttons are disabled while the next page loads', () => {
    const m = renderToStaticMarkup(<Pager page={2} pages={5} busy onPage={() => {}} />)
    expect(m.match(/disabled=""/g)?.length).toBe(2)
  })
})

describe('Markdown', () => {
  test('renders a pipe table as a real table', () => {
    const html = renderToStaticMarkup(<Markdown text={'Fees:\n\n| Date | Fee |\n| --- | --- |\n| Dec 1 | 0.01 USDC |'} />)
    expect(html).toContain('<table')
    expect(html).toContain('<th')
    expect(html).toContain('0.01 USDC')
  })
  test('bold, code and lists work', () => {
    const html = renderToStaticMarkup(<Markdown text={'**Done** with `tBTC`\n\n- one\n- two'} />)
    expect(html).toContain('<strong>Done</strong>')
    expect(html).toContain('<code')
    expect(html).toContain('<ul')
  })
  test('HTML, scripts and links in a message are plain text, never elements', () => {
    const html = renderToStaticMarkup(<Markdown text={'<img src=x onerror=alert(1)> <script>alert(1)</script> [click](javascript:alert(1))'} />)
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<a ')
    expect(html).toContain('&lt;script&gt;')
  })
})
