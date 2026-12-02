import { Button } from './ui'

/**
 * The page controls every server-paged list shares: Previous, "Page X of Y", Next. It shows nothing for a single page.
 * `busy` greys the buttons while the next page loads so a double click cannot skip a page.
 */
export function Pager({ page, pages, total, onPage, busy, className }: { page: number; pages: number; total?: number; onPage: (page: number) => void; busy?: boolean; className?: string }) {
  if (pages <= 1) return null
  return (
    <nav aria-label="Page controls" className={className ?? 'flex items-center justify-between gap-2 border-t border-line px-3 py-2 text-xs text-mute'}>
      <Button variant="ghost" className="min-h-[36px] px-3 text-xs" disabled={page <= 1 || busy} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <span className="num text-center" aria-live="polite">
        Page {page} of {pages}
        {total !== undefined ? <span className="hidden sm:inline">{` (${total.toLocaleString()} total)`}</span> : null}
      </span>
      <Button variant="ghost" className="min-h-[36px] px-3 text-xs" disabled={page >= pages || busy} onClick={() => onPage(page + 1)}>
        Next
      </Button>
    </nav>
  )
}
