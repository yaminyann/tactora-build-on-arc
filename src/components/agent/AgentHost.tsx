/**
 * The one Agent of the visit. It mounts the first time the Agent page or the side panel is opened and then stays, so the
 * conversation, a proposal waiting for the button and the strategies carry from page to page. It draws the page, the panel
 * or nothing.
 */
import { useCallback } from 'react'
import type { NetworkConfig } from '@/trading/networks'
import { PageFade } from '../motion'
import { Modal, Button } from '../ui'
import { AgentPage } from './AgentPage'
import { AgentPanel } from './AgentPanel'
import { CommandList, PermissionPanel } from './cards'
import { useAgentDock } from './dock'
import { PermissionRow, SAFETY, Toggles } from './options'
import { useAgentSession, type AgentSession } from './useAgentSession'

function Sheets({ a }: { a: AgentSession }) {
  const { setSheet } = a
  // Stable, so a dialog keeps its focus while the data behind it refreshes.
  const close = useCallback(() => setSheet(null), [setSheet])
  return (
    <>
      <Modal open={a.sheet === 'permission'} onClose={close} title="Permission and limits">
        <PermissionPanel spent={a.spent} onReset={a.resetSpent} />
        <ul className="mt-4 space-y-1.5 text-xs text-mute">
          <li>{SAFETY}</li>
          <li>Every action is read back with exact amounts, prices and fees first.</li>
          <li>A plan older than a minute is rebuilt and shown again.</li>
          <li>It uses your slippage and expiry settings and the same checks as the order forms.</li>
        </ul>
      </Modal>
      <Modal open={a.sheet === 'commands'} onClose={close} title="Commands">
        <p className="mb-3 text-xs text-mute">Tap one to put it in the box. Change the numbers, then send.</p>
        <CommandList groups={a.commands} onPick={a.insert} />
      </Modal>
      <Modal open={a.sheet === 'options'} onClose={close} title="Agent options">
        <PermissionRow a={a} />
        <Button className="mt-2 w-full" onClick={() => setSheet('commands')}>
          All commands
        </Button>
        <div className="mt-3 border-t border-line pt-1">
          <Toggles a={a} />
        </div>
        <p className="mt-2 text-xs text-mute">{SAFETY}</p>
      </Modal>
    </>
  )
}

export function AgentHost({ network, onPage, panel, beside }: { network: NetworkConfig; onPage: boolean; panel: boolean; beside: boolean }) {
  const a = useAgentSession(network, onPage)
  const { setOpen } = useAgentDock()
  if (!onPage && !panel) return null
  return (
    <>
      {onPage ? (
        <PageFade pageKey="agent">
          <AgentPage a={a} />
        </PageFade>
      ) : (
        <AgentPanel a={a} beside={beside} onClose={() => setOpen(false)} />
      )}
      <Sheets a={a} />
    </>
  )
}
