import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Mic } from 'lucide-react'
import { adminCall } from '@/trading/platform'
import { fmtMs, useAdminGet, type VoiceDto } from '@/trading/adminApi'
import { Button, Notice, Skeleton, Switch } from '../ui'
import { Card, errText, Fact, Pill, Stat, StatGrid } from './ui'
import { EventLog } from './AgentChat'

export function VoiceTab({ token, goKeys }: { token: string; goKeys: () => void }) {
  const qc = useQueryClient()
  const q = useAdminGet<VoiceDto>(token, '/admin/voice', { refetchMs: 15_000 })
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => adminCall(token, '/admin/voice', { method: 'PUT', body: JSON.stringify({ enabled }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin'] })
      void qc.invalidateQueries({ queryKey: ['backend-health'] })
    },
  })
  const test = useMutation({ mutationFn: () => adminCall<{ ok: boolean; ms: number; error: string | null }>(token, '/admin/voice/test', { method: 'POST' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin'] }) })

  if (q.isError) return <Notice tone="error" title="Could not load the voice settings">{errText(q.error)}</Notice>
  const v = q.data
  if (!v) return <Skeleton className="h-72" />
  const failRate = v.last24h && v.last24h.total > 0 ? Math.round((v.last24h.failed / v.last24h.total) * 100) : 0
  return (
    <div className="space-y-4">
      {!v.keyPresent && (
        <Notice tone="warn" title="Voice input has no speech key on this server">
          Add a Groq key (free tier) under Platform, API keys as GROQ_API_KEY, or point AGENT_STT_URL at your own Whisper server. Until then the microphone button stays off for every visitor.{' '}
          <button className="font-semibold underline underline-offset-2" onClick={goKeys}>
            Open API keys
          </button>
        </Notice>
      )}
      <StatGrid cols={4}>
        <Stat label="Status" value={v.enabled ? 'On' : v.keyPresent ? 'Off' : 'No key'} tone={v.enabled ? 'up' : 'warn'} sub={v.provider ? `${v.provider}` : undefined} />
        <Stat label="Clips (24 h)" value={v.last24h?.total ?? 0} sub={`${v.last24h?.failed ?? 0} failed${failRate ? ` (${failRate}%)` : ''}`} tone={failRate >= 50 ? 'down' : undefined} />
        <Stat label="Average time" value={fmtMs(v.last24h?.avgMs)} sub="upload plus transcription" />
        <Stat label="Clips left today" value={v.dailyLeft} sub={v.dailyCalls ? `of ${v.dailyCalls}` : undefined} />
      </StatGrid>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Voice input" hint="Speech to text for the microphone button. The audio is held in memory for one request and is never stored; only the text a visitor sends is saved, like a typed message.">
          <div className="mb-3 flex items-center justify-between gap-3 rounded-2xl bg-raised px-3.5 py-3">
            <div>
              <div className="text-sm font-semibold">Let visitors use the microphone</div>
              <div className="text-xs text-mute">{v.keyPresent ? 'Switch off to stop all voice input at once; switch on to resume.' : 'Needs a key first.'}</div>
            </div>
            <Switch checked={v.switchedOn} onChange={(on) => toggle.mutate(on)} disabled={!v.keyPresent || toggle.isPending} label="Voice" />
          </div>
          {toggle.isError && <p className="mb-2 text-xs font-semibold text-down">{errText(toggle.error)}</p>}
          <Fact label="Provider">{v.provider ?? '-'}</Fact>
          <Fact label="Model">{v.model ?? '-'}</Fact>
          <Fact label="Longest clip">{v.maxSeconds ? `${v.maxSeconds} seconds` : '-'}</Fact>
          <Fact label="Daily limit">{v.dailyCalls ?? '-'}</Fact>
          <Fact label="Replies spoken aloud">Browser speech, no cost</Fact>
        </Card>

        <Card title="Test the speech service" hint="Sends a one-second silent clip to the provider with your key. It proves the key, the endpoint and the model answer, without any real speech.">
          <Button variant="primary" loading={test.isPending} disabled={!v.enabled} onClick={() => test.mutate()}>
            <Mic className="h-4 w-4" aria-hidden="true" /> Run speech test
          </Button>
          {!v.enabled && <p className="mt-2 text-xs text-mute">Switch voice on (and set a key) to test it.</p>}
          {test.data && (
            <p className="mt-3 text-sm" role="status">
              {test.data.ok ? <Pill tone="up">Works</Pill> : <Pill tone="down">Failed</Pill>} <span className="text-mute">{test.data.ok ? `The provider accepted the clip in ${fmtMs(test.data.ms)}.` : test.data.error}</span>
            </p>
          )}
          {test.isError && <p className="mt-3 text-xs font-semibold text-down">{errText(test.error)}</p>}
        </Card>
      </div>

      <EventLog token={token} kinds={['voice', 'test']} defaultKind="voice" title="Voice clips" hint="Each clip sent for transcription: when, who, how long it took, whether the provider answered. Never the audio and never the words." />
    </div>
  )
}
