import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getDb } from '#/lib/db'
import type { UploadedFileRef } from '#/lib/types'

const DANGEROUS_EXTENSIONS = new Set([
  'exe',
  'bat',
  'cmd',
  'com',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'html',
  'htm',
  'xhtml',
  'js',
  'mjs',
  'cjs',
  'php',
  'phtml',
  'jsp',
  'asp',
  'aspx',
  'svg',
  'jar',
  'dll',
  'so',
  'msi',
  'vbs',
  'scr',
  'reg',
])

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif'])
const IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
])

export function resolveUploadsDir(): string {
  if (process.env.HELPDESK_UPLOADS_DIR) {
    return process.env.HELPDESK_UPLOADS_DIR
  }
  const prodDir = '/app/data'
  if (process.env.NODE_ENV === 'production' || fs.existsSync(prodDir)) {
    return path.join(prodDir, 'uploads')
  }
  return path.join(process.cwd(), 'data', 'uploads')
}

function extractExt(filename: string): string {
  const base = path.basename(filename)
  const idx = base.lastIndexOf('.')
  if (idx <= 0 || idx === base.length - 1) return ''
  return base.slice(idx + 1).toLowerCase().replace(/[^a-z0-9]/g, '')
}

export interface StoredFileRow {
  id: string
  ticket_id: string | null
  kind: 'image' | 'file'
  original_name: string
  stored_name: string
  mime_type: string
  size: number
  created_at: string
}

export async function saveUploadedFile(params: {
  file: File
  ticketId?: string | null
  maxSizeMb?: number
}): Promise<UploadedFileRef> {
  const originalName = path.basename(params.file.name || 'unnamed').slice(0, 200)
  const ext = extractExt(originalName)
  const mimeType = (params.file.type || 'application/octet-stream').toLowerCase()

  if (ext && DANGEROUS_EXTENSIONS.has(ext)) {
    throw new Error(`不允许上传 .${ext} 类型的文件`)
  }

  const isImage = IMAGE_MIMES.has(mimeType) || IMAGE_EXTENSIONS.has(ext)
  const kind: 'image' | 'file' = isImage ? 'image' : 'file'

  const maxMb = Math.min(20, Math.max(1, params.maxSizeMb ?? 10))
  const maxBytes = maxMb * 1024 * 1024

  if (params.file.size <= 0) {
    throw new Error('文件内容为空')
  }
  if (params.file.size > maxBytes) {
    throw new Error(`单个文件大小不能超过 ${maxMb}MB`)
  }

  const id = `upl_${crypto.randomBytes(10).toString('hex')}`
  const safeExt = ext ? `.${ext}` : isImage ? '.png' : '.bin'
  const storedName = `${id}${safeExt}`

  const dir = resolveUploadsDir()
  fs.mkdirSync(dir, { recursive: true })
  const destPath = path.join(dir, storedName)

  const buf = Buffer.from(await params.file.arrayBuffer())
  fs.writeFileSync(destPath, buf)

  const db = getDb()
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO uploaded_files (
      id, ticket_id, kind, original_name, stored_name, mime_type, size, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    params.ticketId ?? null,
    kind,
    originalName,
    storedName,
    mimeType,
    buf.length,
    now,
  )

  return {
    id,
    name: originalName,
    size: buf.length,
    mimeType,
    url: `/apps/helpdesk/api/uploads/${id}`,
    kind,
  }
}

/**
 * 保存门户自定义 Logo：严格仅允许 png/jpg/jpeg/webp/gif（严禁 .svg 防 XSS），单文件 <= 2MB。
 */
export async function savePortalLogoFile(file: File): Promise<UploadedFileRef> {
  const originalName = path.basename(file.name || 'logo.png').slice(0, 200)
  const ext = extractExt(originalName)
  const mimeType = (file.type || '').toLowerCase()

  if (ext === 'svg' || mimeType.includes('svg')) {
    throw new Error('不支持上传 SVG 图标，请使用 PNG / JPG / WebP / GIF 图片')
  }
  if (!IMAGE_EXTENSIONS.has(ext) && !IMAGE_MIMES.has(mimeType)) {
    throw new Error('仅支持 PNG / JPG / JPEG / WebP / GIF 格式图片')
  }
  if (file.size <= 0) {
    throw new Error('图标文件不能为空')
  }
  if (file.size > 2 * 1024 * 1024) {
    throw new Error('门户图标大小不能超过 2MB')
  }

  return saveUploadedFile({ file, maxSizeMb: 2 })
}

export function getUploadedFileRecord(id: string): StoredFileRow | null {
  if (!/^upl_[a-f0-9]{20}$/.test(id)) return null
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM uploaded_files WHERE id = ?')
    .get(id) as StoredFileRow | undefined
  return row ?? null
}

export function readUploadedFileBuffer(record: StoredFileRow): Buffer | null {
  const dir = resolveUploadsDir()
  const safeName = path.basename(record.stored_name)
  const fullPath = path.join(dir, safeName)
  if (!fullPath.startsWith(path.resolve(dir))) return null
  if (!fs.existsSync(fullPath)) return null
  return fs.readFileSync(fullPath)
}

// 60s 短时下载令牌（支持文件附件与 CSV 导出）
interface DownloadTokenEntry {
  kind: 'file' | 'csv'
  fileId?: string
  csvContent?: string
  filename?: string
  expiresAt: number
}

const DOWNLOAD_TOKENS_KEY = Symbol.for('helpdesk.download-tokens')

function tokenStore(): Map<string, DownloadTokenEntry> {
  const g = globalThis as unknown as Record<
    symbol,
    Map<string, DownloadTokenEntry> | undefined
  >
  return (g[DOWNLOAD_TOKENS_KEY] ??= new Map())
}

function sweepExpired(store: Map<string, DownloadTokenEntry>): void {
  const now = Date.now()
  for (const [k, v] of store.entries()) {
    if (v.expiresAt <= now) store.delete(k)
  }
}

export function createShortFileDownloadToken(
  fileId: string,
  ttlMs = 60_000,
): string {
  const store = tokenStore()
  sweepExpired(store)
  const token = crypto.randomBytes(18).toString('base64url')
  store.set(token, { kind: 'file', fileId, expiresAt: Date.now() + ttlMs })
  return token
}

export function createShortCsvDownloadToken(
  csvContent: string,
  filename: string,
  ttlMs = 60_000,
): string {
  const store = tokenStore()
  sweepExpired(store)
  const token = crypto.randomBytes(18).toString('base64url')
  store.set(token, {
    kind: 'csv',
    csvContent,
    filename,
    expiresAt: Date.now() + ttlMs,
  })
  return token
}

export function resolveShortDownloadToken(
  token: string,
): DownloadTokenEntry | null {
  const store = tokenStore()
  const entry = store.get(token)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    store.delete(token)
    return null
  }
  return entry
}
