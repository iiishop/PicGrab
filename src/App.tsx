import { Capacitor } from '@capacitor/core'
import { ShaftMonitor } from './ShaftMonitor'

export default function App() {
  return (
    <main>
      <ShaftMonitor android={Capacitor.getPlatform() === 'android'} />
    </main>
  )
}
