import { Capacitor, registerPlugin } from '@capacitor/core'

type Target = { address: string }
interface Computer {
  read(): Promise<Target>
  save(target: Target): Promise<void>
  openTailscale(): Promise<void>
}

// Only a format check. A saved address says nothing about reachability or authorization.
export function validAddress(value: string) {
  const parts = value.split('.')
  return (
    parts.length === 4 &&
    parts[0] === '100' &&
    +parts[1] >= 64 &&
    +parts[1] <= 127 &&
    parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && +part <= 255) &&
    value !== '100.100.100.100'
  )
}

let draft = ''
export const computer: Computer =
  Capacitor.getPlatform() === 'android'
    ? registerPlugin<Computer>('Computer')
    : {
        async read() {
          return { address: draft }
        },
        async save({ address }) {
          draft = address
        },
        async openTailscale() {
          throw new Error('请在 Android 手机上打开 Tailscale')
        },
      }
