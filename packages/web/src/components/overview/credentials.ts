// Project accounts never enter the HTTP client, Pinia, shell environment or log stream.
export type Account = { id: string; label: string; username: string; note: string }
type Credentials = Account & { password: string }
type Sealed = { id: string; projectId: string; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer }
const encoder = new TextEncoder()

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('zephyr-development-accounts', 1)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('keys')
      db.createObjectStore('accounts', { keyPath: ['projectId', 'id'] }).createIndex('project', 'projectId')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
async function transaction<T>(table: 'keys' | 'accounts', mode: IDBTransactionMode,
  task: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openStore()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(table, mode)
      const request = task(tx.objectStore(table))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}

async function key(projectId: string, create = false): Promise<CryptoKey> {
  const read = () => transaction<CryptoKey | undefined>('keys', 'readonly', s => s.get(projectId))
  const existing = await read()
  if (existing) return existing
  if (!create) throw new Error('无法读取本机密钥')
  const generated = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  try {
    await transaction('keys', 'readwrite', s => s.add(generated, projectId))
    return generated
  } catch (error) {
    // Another tab may have initialized this project during key generation.
    const other = await read()
    if (!other) throw error
    return other
  }
}

function params({ id, projectId, iv }: Omit<Sealed, 'ciphertext'>) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode(JSON.stringify([projectId, id])) }
}
async function decrypt(record: Sealed, k: CryptoKey): Promise<Credentials> {
  const data = await crypto.subtle.decrypt(params(record), k, record.ciphertext)
  return JSON.parse(new TextDecoder().decode(data))
}
export async function listAccounts(projectId: string): Promise<Account[]> {
  const rows = await transaction<Sealed[]>('accounts', 'readonly', s => s.index('project').getAll(projectId))
  if (!rows.length) return []
  const k = await key(projectId)
  return Promise.all(rows.map(async row => {
    const { id, label, username, note } = await decrypt(row, k)
    return { id, label, username, note }
  }))
}
export async function accountPassword(projectId: string, id: string) {
  const record = await transaction<Sealed>('accounts', 'readonly', s => s.get([projectId, id]))
  return (await decrypt(record, await key(projectId))).password
}
export async function saveAccount(projectId: string, account: Account, password: string) {
  const k = await key(projectId, true)
  const value = { ...account, password: password || await accountPassword(projectId, account.id) }
  const header = { id: account.id, projectId, iv: crypto.getRandomValues(new Uint8Array(12)) }
  const ciphertext = await crypto.subtle.encrypt(params(header), k, encoder.encode(JSON.stringify(value)))
  await transaction('accounts', 'readwrite', s => s.put({ ...header, ciphertext }))
}
export async function deleteAccount(projectId: string, id: string) {
  await transaction('accounts', 'readwrite', s => s.delete([projectId, id]))
}
