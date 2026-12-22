import { badRequest, notFound, readJson, requireUser } from '#/lib/auth'
import {
  createShortFileDownloadToken,
  getUploadedFileRecord,
  readUploadedFileBuffer,
  resolveShortDownloadToken,
  saveUploadedFile,
} from '#/lib/uploads'

function encodeContentDisposition(filename: string, inline: boolean): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  const encoded = encodeURIComponent(filename)
  return `${inline ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

export async function handleUploadFile(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return badRequest('请使用 multipart/form-data 上传文件')
  }

  const file = formData.get('file')
  if (!(file instanceof File)) {
    return badRequest('未找到上传文件字段 file')
  }
  const ticketId = formData.get('ticketId')

  try {
    const saved = await saveUploadedFile({
      file,
      ticketId: typeof ticketId === 'string' && ticketId ? ticketId : null,
      maxSizeMb: 10,
    })
    return Response.json({ file: saved }, { status: 201 })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}

export async function handleServeUpload(
  request: Request,
  id: string,
): Promise<Response> {
  const record = getUploadedFileRecord(id)
  if (!record) return notFound('文件不存在')

  const buf = readUploadedFileBuffer(record)
  if (!buf) return notFound('文件内容已丢失')

  const url = new URL(request.url)
  const forceDownload = url.searchParams.get('download') === '1'
  const inline = !forceDownload && record.kind === 'image'

  return new Response(new Uint8Array(buf), {
    status: 200,
    headers: {
      'Content-Type': record.mime_type || 'application/octet-stream',
      'Content-Length': String(buf.length),
      'Content-Disposition': encodeContentDisposition(record.original_name, inline),
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function handleSignDownload(request: Request): Promise<Response> {
  const body = await readJson<{ fileId?: string }>(request)
  const fileId = body?.fileId?.trim() ?? ''
  if (!fileId) return badRequest('缺少 fileId')

  const record = getUploadedFileRecord(fileId)
  if (!record) return notFound('文件不存在')

  const token = createShortFileDownloadToken(record.id, 60_000)
  return Response.json({
    url: `/apps/helpdesk/api/downloads/${token}`,
    filename: record.original_name,
    expiresIn: 60,
  })
}

export async function handleShortDownload(token: string): Promise<Response> {
  const entry = resolveShortDownloadToken(token)
  if (!entry) return notFound('下载链接已过期或无效')

  if (entry.kind === 'csv' && entry.csvContent) {
    const buf = Buffer.from(entry.csvContent, 'utf-8')
    return new Response(new Uint8Array(buf), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Length': String(buf.length),
        'Content-Disposition': encodeContentDisposition(
          entry.filename || 'tickets.csv',
          false,
        ),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }

  if (entry.kind === 'file' && entry.fileId) {
    const record = getUploadedFileRecord(entry.fileId)
    if (!record) return notFound('文件不存在')
    const buf = readUploadedFileBuffer(record)
    if (!buf) return notFound('文件内容已丢失')

    return new Response(new Uint8Array(buf), {
      status: 200,
      headers: {
        'Content-Type': record.mime_type || 'application/octet-stream',
        'Content-Length': String(buf.length),
        'Content-Disposition': encodeContentDisposition(
          record.original_name,
          false,
        ),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }

  return notFound('下载链接无效')
}
