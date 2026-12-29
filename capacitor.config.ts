import type { CapacitorConfig } from '@capacitor/cli'

export default {
  appId: 'com.iiishop.picgrab',
  appName: 'PicGrab',
  webDir: 'dist',
  // Capacitor debug logs otherwise include plugin arguments such as the target address.
  android: { loggingBehavior: 'none' },
} satisfies CapacitorConfig
