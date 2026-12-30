import { createElement, lazy, useState, type ComponentType } from 'react'

/*
 * A page whose code is a file of its own. It is fetched the first time the page is shown, or earlier with `preload()`
 * (App.tsx: when the browser is idle, or a link is about to be pressed), after which the page draws at once.
 */

/** After a new version is deployed, a tab that is still open asks for files that are gone: reload once to get the new ones. */
function reloadOnce(): void {
  try {
    if (Date.now() - Number(sessionStorage.getItem('tactora-reload') ?? 0) < 30_000) return
    sessionStorage.setItem('tactora-reload', String(Date.now()))
  } catch {
    return // without storage there is no way to know we have not just reloaded, so let the error show
  }
  window.location.reload()
}

export function lazyPage<P extends object>(load: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | null = null
  let pending: Promise<ComponentType<P>> | null = null
  const fetchIt = (): Promise<ComponentType<P>> =>
    (pending ??= load().then(
      (component) => (ready = component),
      (error: unknown) => {
        pending = null
        throw error
      },
    ))
  const Later = lazy(() =>
    fetchIt().then(
      (component) => ({ default: component }),
      (error: unknown) => {
        reloadOnce()
        throw error
      },
    ),
  ) as unknown as ComponentType<P>

  function Page(props: P) {
    // Chosen once for each mount: changing the component type later would remount the page and lose what was typed.
    const [Chosen] = useState<ComponentType<P>>(() => ready ?? Later)
    return createElement(Chosen, props)
  }
  Page.preload = (): void => void fetchIt().catch(() => undefined)
  return Page
}
