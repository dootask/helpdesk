import {
  ASSIGN_STRATEGY_LABEL,
  autoAssignForQueue,
} from '#/lib/assignment'
import {
  badRequest,
  forbidden,
  notFound,
  readJson,
  requireAgent,
  requireUser,
  tokenFrom,
} from '#/lib/auth'
import { ensureBot, resolveUsers } from '#/lib/dootask-server'
import {
  notifyAutoAssignedTicket,
  notifyNewTicket,
  notifyTicketAssigned,
  refreshAllAgentBadges,
} from '#/lib/notifications'
import { listFaqs } from '#/lib/repo/faqs'
import {
  getBotConfig,
  getPortalSettings,
  listCannedResponses,
  listQueues,
  listSlaPolicies,
  recordKnownAdminAgentId,
} from '#/lib/repo/settings'
import {
  addTicketComment,
  buildTicketsCsv,
  canUserViewTicket,
  createTicket,
  deleteTicket,
  getAnalyticsSummary,
  getTicketById,
  getTicketComments,
  listMergedFromTickets,
  listTickets,
  mergeTicketIntoTarget,
  submitTicketCsat,
  updateTicket,
} from '#/lib/repo/tickets'
import { createShortCsvDownloadToken } from '#/lib/uploads'
import type {
  TicketPriority,
  TicketStatus,
  TicketView,
  UploadedFileRef,
} from '#/lib/types'

const VALID_STATUSES = new Set<TicketStatus>([
  'open',
  'in_progress',
  'pending_customer',
  'resolved',
  'closed',
])

const VALID_PRIORITIES = new Set<TicketPriority>([
  'urgent',
  'high',
  'normal',
  'low',
])

export async function handleGetMe(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const token = tokenFrom(request)
  if (user.isAgent) {
    recordKnownAdminAgentId(user.userid)
    if (token && !getBotConfig().token) {
      void ensureBot(token)
    }
  }

  return Response.json({
    user,
    version: process.env.HELPDESK_VERSION || '0.3.1',
    queues: listQueues(),
    slaPolicies: listSlaPolicies(),
    cannedResponses: user.isAgent ? listCannedResponses() : [],
    faqs: user.isAgent ? listFaqs() : [],
    portalSettings: getPortalSettings(),
    botReady: Boolean(getBotConfig().token),
  })
}

export async function handleListTickets(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const url = new URL(request.url)
  const view = (url.searchParams.get('view') || (user.isAgent ? 'all' : 'submitted')) as TicketView
  const status = (url.searchParams.get('status') || 'all') as TicketStatus | 'all'
  const priority = (url.searchParams.get('priority') || 'all') as TicketPriority | 'all'
  const queueId = url.searchParams.get('queueId') || 'all'
  const keyword = url.searchParams.get('keyword') || ''

  const result = listTickets({
    user,
    view,
    status,
    priority,
    queueId,
    keyword,
  })
  return Response.json(result)
}

export async function handleCreateTicket(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const body = await readJson<{
    title?: string
    description?: string
    priority?: TicketPriority
    queueId?: string
    assigneeId?: number | null
    attachments?: Array<UploadedFileRef>
  }>(request)
  if (!body) return badRequest('请求体格式错误')

  const title = body.title?.trim() ?? ''
  if (title.length < 2 || title.length > 200) {
    return badRequest('工单标题需为 2 到 200 个字符', 'INVALID_TITLE')
  }
  const description = body.description?.trim() ?? ''
  if (description.length > 10000) {
    return badRequest('工单描述不能超过 10000 字符', 'INVALID_DESCRIPTION')
  }

  const priority: TicketPriority =
    body.priority && VALID_PRIORITIES.has(body.priority)
      ? body.priority
      : 'normal'

  let assigneeId: number | null = null
  let assigneeName = ''
  let assigneeAvatar = ''
  let autoAssignedStrategy: 'round_robin' | 'least_loaded' | null = null
  const token = tokenFrom(request)

  if (user.isAgent && typeof body.assigneeId === 'number' && body.assigneeId > 0) {
    assigneeId = body.assigneeId
  } else {
    const resolvedQueueId = body.queueId || listQueues()[0]?.id || 'q_tech'
    const auto = autoAssignForQueue(resolvedQueueId)
    if (auto) {
      assigneeId = auto.assigneeId
      autoAssignedStrategy = auto.strategy
    }
  }

  if (assigneeId) {
    const resolved = await resolveUsers([assigneeId], token)
    assigneeName = resolved[assigneeId]?.nickname || `用户#${assigneeId}`
    assigneeAvatar = resolved[assigneeId]?.avatar || ''
  }

  const ticket = createTicket({
    title,
    description,
    priority,
    queueId: body.queueId,
    source: 'internal',
    requesterType: 'internal',
    requesterId: user.userid,
    requesterName: user.nickname,
    requesterEmail: user.email || '',
    requesterAvatar: user.avatar || '',
    assigneeId,
    assigneeName,
    assigneeAvatar,
    attachments: Array.isArray(body.attachments) ? body.attachments.slice(0, 10) : [],
  })

  if (autoAssignedStrategy && assigneeId) {
    addTicketComment({
      ticketId: ticket.id,
      visibility: 'internal',
      authorType: 'system',
      authorId: null,
      authorName: '系统',
      content: `系统自动分派给 ${assigneeName}（策略：${ASSIGN_STRATEGY_LABEL[autoAssignedStrategy]}）`,
    })
    void notifyAutoAssignedTicket(ticket, autoAssignedStrategy, token)
  } else {
    void notifyNewTicket(ticket, token)
  }
  return Response.json({ ticket }, { status: 201 })
}

export async function handleGetTicket(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const ticket = getTicketById(id)
  if (!ticket) return notFound('工单不存在')
  if (!canUserViewTicket(user, ticket)) {
    return forbidden('无权查看此工单')
  }

  const comments = getTicketComments(ticket.id, user.isAgent)
  const mergedFrom = user.isAgent ? listMergedFromTickets(ticket.id) : []
  return Response.json({ ticket, comments, mergedFrom })
}

export async function handleMergeTicket(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const body = await readJson<{
    targetTicketId?: string
    publicNote?: string
  }>(request)
  const targetTicketId = body?.targetTicketId?.trim() ?? ''
  if (!targetTicketId) {
    return badRequest('请选择要合并到的主工单')
  }

  try {
    const { sourceTicket, targetTicket } = mergeTicketIntoTarget({
      sourceId: id,
      targetId: targetTicketId,
      operatorId: user.userid,
      operatorName: user.nickname,
      operatorAvatar: user.avatar || '',
      publicNote: body?.publicNote,
    })

    void refreshAllAgentBadges(
      [sourceTicket.assigneeId, targetTicket.assigneeId].filter(
        (n): n is number => typeof n === 'number' && n > 0,
      ),
    )

    return Response.json({
      ticket: sourceTicket,
      targetTicket: {
        id: targetTicket.id,
        ticketNo: targetTicket.ticketNo,
        title: targetTicket.title,
        status: targetTicket.status,
      },
    })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}

export async function handleUpdateTicket(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const existing = getTicketById(id)
  if (!existing) return notFound('工单不存在')

  const body = await readJson<{
    title?: string
    description?: string
    status?: TicketStatus
    priority?: TicketPriority
    queueId?: string
    assigneeId?: number | null
    assigneeName?: string
    assigneeAvatar?: string
  }>(request)
  if (!body) return badRequest('请求体格式错误')

  if (body.status && !VALID_STATUSES.has(body.status)) {
    return badRequest('无效的工单状态')
  }
  if (body.priority && !VALID_PRIORITIES.has(body.priority)) {
    return badRequest('无效的优先级')
  }

  const token = tokenFrom(request)
  let assigneeName = body.assigneeName
  let assigneeAvatar = body.assigneeAvatar
  if (
    typeof body.assigneeId === 'number' &&
    body.assigneeId > 0 &&
    !assigneeName
  ) {
    const resolved = await resolveUsers([body.assigneeId], token)
    assigneeName = resolved[body.assigneeId]?.nickname || `用户#${body.assigneeId}`
    assigneeAvatar = resolved[body.assigneeId]?.avatar || ''
  }

  try {
    const updated = updateTicket(existing.id, {
      title: body.title,
      description: body.description,
      status: body.status,
      priority: body.priority,
      queueId: body.queueId,
      assigneeId: body.assigneeId,
      assigneeName,
      assigneeAvatar,
    })
    if (!updated) return notFound('工单不存在')

    if (
      body.assigneeId &&
      body.assigneeId !== existing.assigneeId
    ) {
      void notifyTicketAssigned(updated, user.nickname, token)
    } else {
      void refreshAllAgentBadges(
        [existing.assigneeId, updated.assigneeId].filter(
          (n): n is number => typeof n === 'number' && n > 0,
        ),
      )
    }

    return Response.json({ ticket: updated })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}

export async function handleDeleteTicket(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const existing = getTicketById(id)
  if (!existing) return notFound('工单不存在')

  const ok = deleteTicket(existing.id)
  if (!ok) return notFound('工单不存在')

  void refreshAllAgentBadges(
    existing.assigneeId ? [existing.assigneeId] : [],
  )
  return Response.json({ deleted: true })
}

export async function handleAddComment(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const ticket = getTicketById(id)
  if (!ticket) return notFound('工单不存在')
  if (!canUserViewTicket(user, ticket)) {
    return forbidden('无权操作此工单')
  }

  const body = await readJson<{
    content?: string
    visibility?: 'public' | 'internal'
    attachments?: Array<UploadedFileRef>
  }>(request)
  if (!body) return badRequest('请求体格式错误')

  const content = body.content?.trim() ?? ''
  const attachments = Array.isArray(body.attachments)
    ? body.attachments.slice(0, 10)
    : []
  if (!content && attachments.length === 0) {
    return badRequest('回复内容或附件不能为空')
  }

  // 严格权限：非坐席成员绝不允许发表内部备注
  const visibility: 'public' | 'internal' =
    user.isAgent && body.visibility === 'internal' ? 'internal' : 'public'

  const result = addTicketComment({
    ticketId: ticket.id,
    visibility,
    authorType: user.isAgent ? 'agent' : 'requester',
    authorId: user.userid,
    authorName: user.nickname,
    authorAvatar: user.avatar || '',
    content: content || '（附件）',
    attachments,
  })

  return Response.json(result, { status: 201 })
}

export async function handleSubmitCsat(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const ticket = getTicketById(id)
  if (!ticket) return notFound('工单不存在')
  if (!canUserViewTicket(user, ticket)) {
    return forbidden('无权评价此工单')
  }

  const body = await readJson<{ score?: number; comment?: string }>(request)
  if (!body || typeof body.score !== 'number' || body.score < 1 || body.score > 5) {
    return badRequest('请选择 1 到 5 星评分')
  }

  try {
    const updated = submitTicketCsat(ticket.id, body.score, body.comment ?? '')
    return Response.json({ ticket: updated })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}

export async function handleGetAnalytics(request: Request): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user
  return Response.json({ analytics: getAnalyticsSummary() })
}

export async function handleExportCsv(request: Request): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const url = new URL(request.url)
  const view = (url.searchParams.get('view') || 'all') as TicketView
  const status = (url.searchParams.get('status') || 'all') as TicketStatus | 'all'
  const priority = (url.searchParams.get('priority') || 'all') as TicketPriority | 'all'
  const queueId = url.searchParams.get('queueId') || 'all'
  const keyword = url.searchParams.get('keyword') || ''

  const { items } = listTickets({
    user,
    view,
    status,
    priority,
    queueId,
    keyword,
  })
  const csv = buildTicketsCsv(items)
  const filename = `helpdesk-tickets-${new Date().toISOString().slice(0, 10)}.csv`
  const token = createShortCsvDownloadToken(csv, filename, 60_000)

  return Response.json({
    url: `/apps/helpdesk/api/downloads/${token}`,
    filename,
    count: items.length,
  })
}
