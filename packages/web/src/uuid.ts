// crypto.randomUUID 仅在安全上下文（https / localhost）可用；
// 通过局域网 IP 或非标端口访问时回退到 Math.random 生成的 UUID v4 形状字符串。
export function uuid(): string {
  const randomUUID = globalThis.crypto?.randomUUID
  if (typeof randomUUID === 'function') return randomUUID.call(globalThis.crypto)
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const value = Math.floor(Math.random() * 16)
    return (character === 'x' ? value : (value & 0x3) | 0x8).toString(16)
  })
}
