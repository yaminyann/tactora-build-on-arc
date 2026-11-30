import { createRoot } from 'react-dom/client'
import '@/index.css'
import { TokenBase } from '@/components/TokenIcon'
import { BRAND } from '@/brand'

/*
 * X (Twitter) header, 1500 x 500, light theme only. Rendered to PNG by scripts/render-social.ts.
 * Safe zones: on desktop the profile picture covers the bottom-left (about x 40-380, y 330-500), and phones crop a
 * little from the top and bottom, so the headline sits high and the bottom-left stays empty.
 */

const PRIMARY = '#7138FF'
const INK = '#18171a'
const MUTE = '#686876'

function Cover() {
  return (
    <div id="art" className="app-bg relative overflow-hidden" style={{ width: 1500, height: 500, minHeight: 500, backgroundAttachment: 'scroll', fontFamily: "'DM Sans', sans-serif", color: INK }}>
      <div className="absolute" style={{ left: 96, top: 74 }}>
        <h1 style={{ margin: 0, fontSize: 86, lineHeight: 1.05, fontWeight: 500, letterSpacing: '-0.035em' }}>
          Trade on Arc
          <br />
          with an{' '}
          <span style={{ position: 'relative', display: 'inline-block', padding: '0 22px', color: PRIMARY, whiteSpace: 'nowrap' }}>
            AI agent
            <svg viewBox="0 0 300 100" preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} aria-hidden="true">
              <ellipse cx="150" cy="50" rx="146" ry="46" fill="none" stroke={PRIMARY} strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
            </svg>
          </span>
        </h1>
        <p style={{ margin: '22px 0 0', fontSize: 28, color: MUTE, letterSpacing: '-0.01em' }}>Advanced orders and an AI agent, from your own wallet.</p>
      </div>

      <div className="absolute" style={{ left: 432, top: 418, height: 52, padding: '0 24px', display: 'flex', alignItems: 'center', borderRadius: 999, background: '#fff', boxShadow: '0 8px 24px -12px rgba(90,90,140,0.45)', fontSize: 22, fontWeight: 600 }}>
        {BRAND.domain}
      </div>

      {/* stacked cards */}
      <div className="absolute" style={{ left: 930, top: 30, width: 580, height: 450, transform: 'scale(0.84)', transformOrigin: 'top left' }}>
        <div className="absolute" style={{ left: 110, top: 24, width: 340, height: 330, borderRadius: 38, background: 'rgba(229,197,255,0.55)', transform: 'rotate(9deg)', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.8)' }} />
        <div className="absolute" style={{ right: 6, top: 56, width: 190, height: 310, borderRadius: 32, background: PRIMARY, transform: 'rotate(5deg)' }}>
          <span className="absolute" style={{ left: 46, top: 16, width: 1.5, height: 278, background: 'rgba(255,255,255,0.4)' }} />
          <span className="absolute" style={{ left: 66, top: 16, width: 1.5, height: 278, background: 'rgba(255,255,255,0.4)' }} />
          <div className="absolute" style={{ right: 22, top: 50, display: 'flex', flexDirection: 'column', gap: 18 }}>
            {['BTC', 'ETH', 'SOL'].map((s) => (
              <span key={s} style={{ display: 'grid', placeItems: 'center', width: 56, height: 56, borderRadius: 999, background: '#fff', boxShadow: '0 6px 14px -6px rgba(20,10,80,0.5)' }}>
                <TokenBase token={{ symbol: s }} size={34} />
              </span>
            ))}
          </div>
        </div>

        <div className="absolute" style={{ left: 8, top: 318, width: 392, padding: '74px 20px 20px', borderRadius: 30, background: '#fff', transform: 'rotate(-5deg)', boxShadow: '0 30px 60px -30px rgba(40,20,120,0.45)' }}>
          <div style={{ fontSize: 14, color: MUTE }}>Proposal, nothing sent</div>
          <div style={{ marginTop: 10, height: 58, borderRadius: 18, background: PRIMARY, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: 18, fontWeight: 600 }}>Review it in the Agent &rarr;</div>
        </div>

        <div className="absolute" style={{ left: 0, top: 26, width: 392, padding: 24, borderRadius: 32, background: '#fff', transform: 'rotate(-5deg)', boxShadow: '0 40px 80px -34px rgba(40,20,120,0.55), 0 0 0 1px rgba(255,255,255,0.9)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, color: MUTE }}>
            <span>Limit buy</span>
            <span>ETH / USDC</span>
          </div>
          <div style={{ display: 'grid', placeItems: 'center', marginTop: 16 }}>
            <span style={{ display: 'grid', placeItems: 'center', width: 92, height: 92, borderRadius: 999, background: 'rgba(193,138,255,0.2)' }}>
              <TokenBase token={{ symbol: 'ETH' }} size={56} />
            </span>
          </div>
          <div style={{ textAlign: 'center', marginTop: 14 }}>
            <div style={{ fontSize: 56, fontWeight: 500, lineHeight: 1, letterSpacing: '-0.03em', color: PRIMARY }}>100 USDC</div>
            <div style={{ marginTop: 6, fontSize: 14, color: MUTE }}>Spend</div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginTop: 18 }}>
            {[
              ['Order type', 'Limit'],
              ['Side', 'Buy'],
              ['Token', 'ETH'],
            ].map(([k, v]) => (
              <div key={k} style={{ padding: '10px 6px', borderRadius: 16, background: '#f2f2f7', textAlign: 'center' }}>
                <div style={{ fontSize: 12, color: MUTE }}>{k}</div>
                <div style={{ marginTop: 2, fontSize: 16, fontWeight: 600 }}>{v}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Cover />)
