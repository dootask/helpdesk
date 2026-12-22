import {
  ASSIGN_STRATEGY_LABEL,
  autoAssignForQueue,
} from '#/lib/assignment'
import { badRequest, notFound, readJson } from '#/lib/auth'
import { resolveUsers } from '#/lib/dootask-server'
import {
  notifyAutoAssignedTicket,
  notifyGuestFollowUp,
  notifyNewTicket,
} from '#/lib/notifications'
import { getPortalSettings, listQueues } from '#/lib/repo/settings'
import {
  addTicketComment,
  createTicket,
  getPublicTicketByToken,
  getTicketInternalIdByTrackToken,
  lookupPublicTicket,
  submitTicketCsat,
} from '#/lib/repo/tickets'
import { saveUploadedFile } from '#/lib/uploads'
import type { TicketPriority, UploadedFileRef } from '#/lib/types'

const VALID_PRIORITIES = new Set<TicketPriority>([
  'urgent',
  'high',
  'normal',
  'low',
])

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function handleGetPortalInfo(): Promise<Response> {
  const portal = getPortalSettings()
  return Response.json({
    portal,
    queues: listQueues(),
  })
}

export async function handlePortalCreateTicket(
  request: Request,
): Promise<Response> {
  const portal = getPortalSettings()
  if (!portal.enabled) {
    return Response.json(
      { error: '对外自助提单门户当前已关闭', code: 'PORTAL_DISABLED' },
      { status: 403 },
    )
  }

  const body = await readJson<{
    title?: string
    description?: string
    queueId?: string
    priority?: TicketPriority
    requesterName?: string
    requesterEmail?: string
    attachments?: Array<UploadedFileRef>
  }>(request)
  if (!body) return badRequest('请求体格式错误')

  const title = body.title?.trim() ?? ''
  if (title.length < 2 || title.length > 200) {
    return badRequest('请输入 2 到 200 字的问题标题', 'INVALID_TITLE')
  }
  const description = body.description?.trim() ?? ''
  if (description.length < 5 || description.length > 10000) {
    return badRequest('请提供至少 5 字的详细问题描述', 'INVALID_DESCRIPTION')
  }
  const requesterName = body.requesterName?.trim() ?? ''
  if (!requesterName || requesterName.length > 60) {
    return badRequest('请输入您的联系人姓名', 'INVALID_NAME')
  }
  const requesterEmail = body.requesterEmail?.trim() ?? ''
  if (!requesterEmail || !EMAIL_RE.test(requesterEmail)) {
    return badRequest('请输入有效的联系邮箱', 'INVALID_EMAIL')
  }

  const priority: TicketPriority =
    body.priority && VALID_PRIORITIES.has(body.priority)
      ? body.priority
      : 'normal'

  const targetQueueId = body.queueId || portal.defaultQueueId
  const auto = autoAssignForQueue(targetQueueId)
  let assigneeId: number | null = null
  let assigneeName = ''
  let assigneeAvatar = ''

  if (auto) {
    assigneeId = auto.assigneeId
    const resolved = await resolveUsers([assigneeId], null)
    assigneeName = resolved[assigneeId]?.nickname || `用户#${assigneeId}`
    assigneeAvatar = resolved[assigneeId]?.avatar || ''
  }

  const ticket = createTicket({
    title,
    description,
    priority,
    queueId: targetQueueId,
    source: 'portal',
    requesterType: 'external',
    requesterId: null,
    requesterName,
    requesterEmail,
    assigneeId,
    assigneeName,
    assigneeAvatar,
    attachments: Array.isArray(body.attachments) ? body.attachments.slice(0, 6) : [],
  })

  if (auto && assigneeId) {
    addTicketComment({
      ticketId: ticket.id,
      visibility: 'internal',
      authorType: 'system',
      authorId: null,
      authorName: '系统',
      content: `系统自动分派给 ${assigneeName}（策略：${ASSIGN_STRATEGY_LABEL[auto.strategy]}）`,
    })
    void notifyAutoAssignedTicket(ticket, auto.strategy, null)
  } else {
    void notifyNewTicket(ticket, null)
  }

  return Response.json(
    {
      ticketNo: ticket.ticketNo,
      trackToken: ticket.trackToken,
      trackUrl: `/apps/helpdesk/track/${ticket.trackToken}`,
    },
    { status: 201 },
  )
}

export async function handleTrackLookup(request: Request): Promise<Response> {
  const body = await readJson<{ ticketNo?: string; trackToken?: string }>(request)
  if (!body?.trackToken?.trim()) {
    return badRequest('请输入有效的查询码')
  }

  const view = body.ticketNo?.trim()
    ? lookupPublicTicket(body.ticketNo, body.trackToken)
    : getPublicTicketByToken(body.trackToken)

  if (!view) {
    return notFound('未找到匹配的工单，请核对工单号与查询码')
  }
  return Response.json({ ticket: view })
}

export async function handleGetPublicTicket(token: string): Promise<Response> {
  const view = getPublicTicketByToken(token)
  if (!view) return notFound('工单不存在或查询码无效')
  return Response.json({ ticket: view })
}

export async function handlePublicReply(
  request: Request,
  token: string,
): Promise<Response> {
  const ticketId = getTicketInternalIdByTrackToken(token)
  if (!ticketId) return notFound('工单不存在或查询码无效')

  const body = await readJson<{
    content?: string
    authorName?: string
    attachments?: Array<UploadedFileRef>
  }>(request)
  if (!body) return badRequest('请求体格式错误')

  const content = body.content?.trim() ?? ''
  const attachments = Array.isArray(body.attachments)
    ? body.attachments.slice(0, 6)
    : []
  if (!content && attachments.length === 0) {
    return badRequest('补充追问内容或附件不能为空')
  }

  const publicBefore = getPublicTicketByToken(token)
  if (!publicBefore) return notFound('工单不存在')
  if (publicBefore.status === 'closed') {
    return badRequest('该工单已关闭，如需继续支持请提交新工单')
  }

  const guestName = body.authorName?.trim() || publicBefore.requesterName || '访客'
  const { ticket } = addTicketComment({
    ticketId,
    visibility: 'public',
    authorType: 'guest',
    authorId: null,
    authorName: guestName,
    content: content || '（附件）',
    attachments,
  })

  void notifyGuestFollowUp(ticket, guestName, content || '上传了新附件')

  return Response.json(
    { ticket: getPublicTicketByToken(token) },
    { status: 201 },
  )
}

export async function handlePublicCsat(
  request: Request,
  token: string,
): Promise<Response> {
  const ticketId = getTicketInternalIdByTrackToken(token)
  if (!ticketId) return notFound('工单不存在或查询码无效')

  const body = await readJson<{ score?: number; comment?: string }>(request)
  if (!body || typeof body.score !== 'number' || body.score < 1 || body.score > 5) {
    return badRequest('请选择 1 到 5 星评分')
  }

  try {
    submitTicketCsat(ticketId, body.score, body.comment ?? '')
    return Response.json({ ticket: getPublicTicketByToken(token) })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}

export async function handlePublicUpload(request: Request): Promise<Response> {
  const portal = getPortalSettings()
  if (!portal.enabled) {
    return Response.json(
      { error: '对外门户已关闭，暂不支持上传', code: 'PORTAL_DISABLED' },
      { status: 403 },
    )
  }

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

  try {
    const saved = await saveUploadedFile({
      file,
      maxSizeMb: 10,
    })
    return Response.json({ file: saved }, { status: 201 })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}
