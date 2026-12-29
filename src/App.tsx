import { ShaftMonitor } from './ShaftMonitor'
import { Capacitor } from '@capacitor/core'

const platform = Capacitor.getPlatform()

export default function App() {
  return (
    <main>
      <svg width="132" height="112" viewBox="0 0 132 112" aria-hidden="true">
        <rect x="12" y="15" width="94" height="78" rx="15" fill="#92bdad" transform="rotate(-12 59 54)" />
        <g transform="rotate(7 73 62)">
          <rect x="23" y="21" width="100" height="82" rx="16" fill="#fff" />
          <rect x="30" y="28" width="86" height="68" rx="10" fill="#dcf3ee" />
          <circle cx="53" cy="48" r="10" fill="#ffac53" />
          <path d="M30 76Q50 55 71 74L93 96H40Q30 96 30 86Z" fill="#529587" />
          <path d="M45 96L87 54Q93 48 99 54L116 71V86Q116 96 106 96Z" fill="#16554e" />
        </g>
      </svg>
      <h1>PicGrab</h1>
      <p>{platform === 'android' ? 'Android' : '开发预览'}</p>
      {platform === 'android' && <ShaftMonitor />}
    </main>
  )
}
