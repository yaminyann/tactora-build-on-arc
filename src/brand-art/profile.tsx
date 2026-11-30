import { createRoot } from 'react-dom/client'
import '@/index.css'

/*
 * X profile picture, 400 x 400, light theme only. X crops it to a circle, so the mark sits inside a white disc
 * well away from the corners. Rendered to PNG by scripts/render-social.ts.
 */

function Profile() {
  return (
    <div id="art" className="app-bg relative overflow-hidden" style={{ width: 400, height: 400, minHeight: 400, backgroundAttachment: 'scroll' }}>
      <div className="absolute" style={{ left: 40, top: 40, width: 320, height: 320, borderRadius: 999, background: '#fff', boxShadow: '0 24px 50px -24px rgba(90,60,200,0.45)', display: 'grid', placeItems: 'center' }}>
        <img src="/tactora-mark.png" alt="Tactora" width={226} height={226} style={{ width: 226, height: 226 }} />
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Profile />)
