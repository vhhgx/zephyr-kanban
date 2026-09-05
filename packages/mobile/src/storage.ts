import { SecureStorage } from '@aparajita/capacitor-secure-storage'
import { BiometricAuth } from '@aparajita/capacitor-biometric-auth'
import type { ConnectionSettings } from './api.js'

const SETTINGS_KEY = 'zephyr.connection'

export async function saveSettings(settings: ConnectionSettings): Promise<void> {
  await SecureStorage.set(SETTINGS_KEY, { ...settings })
}

export async function loadSettings(): Promise<ConnectionSettings | null> {
  const value = await SecureStorage.get(SETTINGS_KEY)
  if (typeof value !== 'object' || value === null) return null
  const settings = value as Partial<ConnectionSettings>
  return typeof settings.serverUrl === 'string' && typeof settings.token === 'string'
    ? { serverUrl: settings.serverUrl, token: settings.token, biometric: settings.biometric === true }
    : null
}

export async function clearSettings(): Promise<void> {
  await SecureStorage.remove(SETTINGS_KEY)
}

export async function biometricAvailable(): Promise<boolean> {
  try {
    return (await BiometricAuth.checkBiometry()).isAvailable
  } catch {
    return false
  }
}

export async function unlockWithBiometrics(): Promise<void> {
  await BiometricAuth.authenticate({
    reason: '解锁 zephyr-kanban 审批',
    cancelTitle: '取消',
    allowDeviceCredential: true,
    iosFallbackTitle: '使用设备密码',
    androidTitle: '解锁 zephyr-kanban',
    androidSubtitle: '确认身份后查看待审批任务',
    androidConfirmationRequired: false,
  })
}
