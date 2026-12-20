import { onBeforeUnmount, shallowRef } from 'vue'
import { api, type ProjectAttachment } from '../api/client.ts'

export const MAX_ATTACHED_IMAGES = 4
const allowed = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
type UploadedImage = Pick<ProjectAttachment, 'filename' | 'originalName'>
interface PendingImage {
  file: File
  url: string
  uploaded?: { sessionId: string; projectId: string | null; image: UploadedImage }
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      resolve(result.slice(result.indexOf(',') + 1))
    }
    reader.onerror = () => reject(new Error(`无法读取图片：${file.name}`))
    reader.readAsDataURL(file)
  })
}

export function useConversationImages() {
  const attachedImages = shallowRef<readonly PendingImage[]>([])

  function addImages(files: readonly File[]): string | null {
    if (files.length + attachedImages.value.length > MAX_ATTACHED_IMAGES) return `每条消息最多附加 ${MAX_ATTACHED_IMAGES} 张图片`
    if (files.some(file => !allowed.has(file.type.toLowerCase()))) return '仅支持 PNG、JPEG、WebP、GIF 图片'
    if (files.some(file => !file.size || file.size > 10 * 1024 * 1024)) return '图片不能为空，且单张不能超过 10 MB'
    attachedImages.value = [...attachedImages.value, ...files.map(file => ({ file, url: URL.createObjectURL(file) }))]
    return null
  }

  function removeImage(url: string) {
    URL.revokeObjectURL(url)
    attachedImages.value = attachedImages.value.filter(image => image.url !== url)
  }

  function clearImages() {
    for (const image of attachedImages.value) URL.revokeObjectURL(image.url)
    attachedImages.value = []
  }

  // Keep the preview local until Send. Retry only the files that failed to upload.
  async function uploadImages(sessionId: string, projectId: string | null): Promise<UploadedImage[]> {
    const images: UploadedImage[] = []
    for (const item of attachedImages.value) {
      if (item.uploaded?.sessionId !== sessionId || item.uploaded.projectId !== projectId) {
        const file = item.file
        const input = { filename: file.name, mimeType: file.type.toLowerCase(), dataBase64: await readFileAsBase64(file) }
        const { filename, originalName } = projectId === null
          ? await api.uploadSessionImage(sessionId, input)
          : await api.uploadAttachment(projectId, input)
        item.uploaded = { sessionId, projectId, image: { filename, originalName } }
      }
      images.push(item.uploaded.image)
    }
    return images
  }
  onBeforeUnmount(clearImages)
  return { attachedImages, addImages, removeImage, clearImages, uploadImages }
}
