import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'dev.zephyr.kanban',
  appName: 'zephyr-kanban',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
}

export default config
