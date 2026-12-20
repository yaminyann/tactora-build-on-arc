import { ChatProvider } from '@/trading/agent/chatStore'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { WagmiProvider } from 'wagmi'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { config } from './config'
import App from './App'
import { installShareSync } from './lib/share'
import { installRouter } from './lib/route'
import { retryDelay, shouldRetry } from './lib/queryRetry'
import './index.css'

// Stale-while-revalidate: a page you come back to draws its cached data at once and refreshes quietly behind it.
// Data stays in memory for 15 minutes, counts as fresh for 10 seconds, and a window focus does not refetch everything.
// A rate limit or a server hiccup is retried (three times, growing jittered pauses); a revert or a bad request is shown at once.
const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, gcTime: 15 * 60_000, refetchOnWindowFocus: false, retry: shouldRetry, retryDelay } },
})

// Before the app draws: a hash-era link (/#/markets) becomes /markets, and a click on one of our own links is a client-side move.
installRouter()
installShareSync()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <ChatProvider>
          <App />
        </ChatProvider>
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
)
