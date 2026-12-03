import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { adminCall, type SecretsResponse } from '@/trading/platform'
import { Badge, Button, Notice, Panel, Skeleton } from './ui'

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

export function ApiKeys({ token }: { token: string }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['admin-secrets', token], queryFn: () => adminCall<SecretsResponse>(token, '/admin/secrets'), retry: false })
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<{ name: string; text: string; ok: boolean } | null>(null)
  const save = useMutation({
    mutationFn: (v: { name: string; value: string }) => adminCall<SecretsResponse>(token, `/admin/secrets/${v.name}`, { method: 'PUT', body: JSON.stringify({ value: v.value }) }),
    onSuccess: (data, v) => {
      qc.setQueryData(['admin-secrets', token], data)
      void qc.invalidateQueries({ queryKey: ['admin-llm'] })
      setDrafts((d) => ({ ...d, [v.name]: '' }))
      setMsg({ name: v.name, text: 'Saved. It is used from the next request.', ok: true })
    },
    onError: (e, v) => setMsg({ name: v.name, text: errText(e), ok: false }),
  })
  const remove = useMutation({
    mutationFn: (name: string) => adminCall<SecretsResponse>(token, `/admin/secrets/${name}`, { method: 'DELETE' }),
    onSuccess: (data, name) => {
      qc.setQueryData(['admin-secrets', token], data)
      void qc.invalidateQueries({ queryKey: ['admin-llm'] })
      setMsg({ name, text: 'Removed. The server environment value, if any, is used again.', ok: true })
    },
    onError: (e, name) => setMsg({ name, text: errText(e), ok: false }),
  })

  return (
    <Panel className="space-y-3 p-4">
      <div>
        <h2 className="text-lg">API keys</h2>
        <p className="text-xs text-mute">Keys saved here are encrypted on the server and never shown again, only the last four characters. A key from the server environment is used when none is saved here.</p>
      </div>
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : q.isError || !q.data ? (
        <Notice tone="error" title="Could not load keys">{errText(q.error)}</Notice>
      ) : (
        <>
          {!q.data.enabled && (
            <Notice tone="warn" title="Saving keys here is off">
              Set SECRETS_ENCRYPTION_KEY (at least 16 random characters) on the server and restart it. Until then, put keys in the server environment. Nothing is ever stored unencrypted.
            </Notice>
          )}
          {q.data.problem && <Notice tone="error" title="Problem with saved keys">{q.data.problem}</Notice>}
          <ul className="divide-y divide-line border border-line">
            {q.data.secrets.map((s) => (
              <li key={s.name} className="grid gap-2 p-3 lg:grid-cols-[1fr_1.2fr] lg:items-start">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{s.label}</span>
                    <Badge tone={s.source === 'none' ? 'warn' : s.source === 'admin' ? 'accent' : 'up'}>{s.source === 'admin' ? `Saved here, ends ${s.hint ?? ''}` : s.source === 'env' ? 'From server environment' : 'Not set'}</Badge>
                  </div>
                  <p className="text-xs text-mute">
                    {s.use}. <span className="num">{s.name}</span>
                    {s.where.startsWith('https://') && (
                      <>
                        {' '}
                        <a href={s.where} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                          Get a key
                        </a>
                      </>
                    )}
                  </p>
                </div>
                <form
                  className="flex flex-wrap gap-2"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const value = (drafts[s.name] ?? '').trim()
                    if (value) save.mutate({ name: s.name, value })
                  }}
                >
                  <label className="min-w-0 flex-1">
                    <span className="sr-only">New value for {s.label}</span>
                    <input
                      type="password"
                      autoComplete="off"
                      disabled={!q.data.enabled}
                      value={drafts[s.name] ?? ''}
                      onChange={(e) => setDrafts((d) => ({ ...d, [s.name]: e.target.value }))}
                      placeholder={s.source === 'admin' ? 'Paste a new key to replace' : 'Paste key'}
                      className="num min-h-[44px] w-full border border-line bg-panel px-3 text-sm disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
                    />
                  </label>
                  <Button type="submit" variant="primary" disabled={!q.data.enabled || !(drafts[s.name] ?? '').trim()} loading={save.isPending && save.variables?.name === s.name}>
                    Save
                  </Button>
                  {s.source === 'admin' && (
                    <Button type="button" variant="danger" onClick={() => remove.mutate(s.name)} loading={remove.isPending && remove.variables === s.name}>
                      Remove
                    </Button>
                  )}
                  {msg?.name === s.name && (
                    <p className={clsx('w-full text-xs font-semibold', msg.ok ? 'text-up' : 'text-down')} role={msg.ok ? 'status' : 'alert'}>
                      {msg.text}
                    </p>
                  )}
                </form>
              </li>
            ))}
          </ul>
          <p className="text-xs text-mute">The Circle Client Key (VITE_CIRCLE_CLIENT_KEY) is part of the web build and cannot be changed here. Set it in the build environment and redeploy the web service.</p>
        </>
      )}
    </Panel>
  )
}
