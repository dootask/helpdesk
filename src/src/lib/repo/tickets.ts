import crypto from 'node:crypto'
import { getDb } from '#/lib/db'
import { getQueueById, getSlaPolicy, listQueues } from '#/lib/repo/settings'
import {
  canTransitionStatus,
  computeSlaDeadlines,
  evaluateTicketSla,
} from '#/lib/sla'
import type {
  AnalyticsSummary,
  AuthUser,
  MergedTicketRef,
  PublicTicketView,
  Ticket,
  TicketComment,
  TicketPriority,
  TicketSource,
  TicketStatus,
  TicketView,
  UploadedFileRef,
} from '#/lib/types'

interface TicketRow {
  id: string
  ticket_no: string
  track_token: string
  title: string
  description: string
  status: TicketStatus
  priority: TicketPriority
  queue_id: string
  source: TicketSource
  requester_type: 'internal' | 'external'
  requester_id: number | null
  requester_name: string
  requester_email: string
  requester_avatar: string
  assignee_id: number | null
  assignee_name: string
  assignee_avatar: string
  attachments_json: string
  first_response_due_at: string
  first_responded_at: string | null
  resolution_due_at: string
  resolved_at: string | null
  closed_at: string | null
  sla_fr_warned_at: string | null
  sla_fr_breached_at: string | null
  sla_res_warned_at: string | null
  sla_res_breached_at: string | null
  csat_score: number | null
  csat_comment: string
  csat_submitted_at: string | null
  merged_into_id?: string | null
  merged_into_code?: string | null
  created_at: string
  updated_at: string
  comment_count?: number
}

interface CommentRow {
  id: string
  ticket_id: string
  visibility: 'public' | 'internal'
  author_type: 'agent' | 'requester' | 'guest' | 'system'
  author_id: number | null
  author_name: string
  author_avatar: string
  content: string
  attachments_json: string
  created_at: string
}

function parseAttachments(raw: string): Array<UploadedFileRef> {
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? (arr as Array<UploadedFileRef>) : []
  } catch {
    return []
  }
}

function hydrateTicket(
  row: TicketRow,
  queueMap: Map<string, { name: string; color: string }>,
  nowMs = Date.now(),
): Ticket {
  const q = queueMap.get(row.queue_id)
  return {
    id: row.id,
    ticketNo: row.ticket_no,
    trackToken: row.track_token,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    queueId: row.queue_id,
    queueName: q?.name ?? '默认队列',
    queueColor: q?.color ?? '#84C56A',
    source: row.source,
    requesterType: row.requester_type,
    requesterId: row.requester_id,
    requesterName: row.requester_name,
    requesterEmail: row.requester_email,
    requesterAvatar: row.requester_avatar || undefined,
    assigneeId: row.assignee_id,
    assigneeName: row.assignee_name,
    assigneeAvatar: row.assignee_avatar || undefined,
    attachments: parseAttachments(row.attachments_json),
    firstResponseDueAt: row.first_response_due_at,
    firstRespondedAt: row.first_responded_at,
    resolutionDueAt: row.resolution_due_at,
    resolvedAt: row.resolved_at,
    closedAt: row.closed_at,
    csatScore: row.csat_score,
    csatComment: row.csat_comment,
    csatSubmittedAt: row.csat_submitted_at,
    mergedIntoId: row.merged_into_id ?? null,
    mergedIntoCode: row.merged_into_code ?? null,
    slaStatus: evaluateTicketSla(
      {
        status: row.status,
        createdAt: row.created_at,
        firstResponseDueAt: row.first_response_due_at,
        firstRespondedAt: row.first_responded_at,
        resolutionDueAt: row.resolution_due_at,
        resolvedAt: row.resolved_at,
      },
      nowMs,
    ),
    commentCount: Number(row.comment_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function hydrateComment(row: CommentRow): TicketComment {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    visibility: row.visibility,
    authorType: row.author_type,
    authorId: row.author_id,
    authorName: row.author_name,
    authorAvatar: row.author_avatar || undefined,
    content: row.content,
    attachments: parseAttachments(row.attachments_json),
    createdAt: row.created_at,
  }
}

function buildQueueMap(): Map<string, { name: string; color: string }> {
  const map = new Map<string, { name: string; color: string }>()
  for (const q of listQueues()) {
    map.set(q.id, { name: q.name, color: q.color })
  }
  return map
}

function nextTicketNo(): string {
  const db = getDb()
  const row = db
    .prepare("SELECT value FROM sys_settings WHERE key = 'ticket_seq'")
    .get() as { value: string } | undefined
  const current = row ? Number.parseInt(row.value, 10) || 1000 : 1000
  const next = current + 1
  db.prepare(
    "INSERT OR REPLACE INTO sys_settings (key, value) VALUES ('ticket_seq', ?)",
  ).run(String(next))
  return `HD-${next}`
}

export function canUserViewTicket(user: AuthUser, ticket: Ticket): boolean {
  if (user.isAgent) return true
  return ticket.requesterId !== null && ticket.requesterId === user.userid
}

export function listTickets(params: {
  user: AuthUser
  view?: TicketView
  status?: TicketStatus | 'all'
  priority?: TicketPriority | 'all'
  queueId?: string
  keyword?: string
}): {
  items: Array<Ticket>
  total: number
  counts: {
    all: number
    mine: number
    unassigned: number
    slaRisk: number
    submitted: number
  }
} {
  const db = getDb()
  const queueMap = buildQueueMap()
  const nowMs = Date.now()

  const baseWhere = params.user.isAgent ? '1=1' : 't.requester_id = ?'
  const baseArgs = params.user.isAgent ? [] : [params.user.userid]

  const rows = db
    .prepare(
      `SELECT t.*,
        (SELECT COUNT(*) FROM ticket_comments c
         WHERE c.ticket_id = t.id ${params.user.isAgent ? '' : "AND c.visibility = 'public'"}) AS comment_count
       FROM tickets t
       WHERE ${baseWhere}
       ORDER BY t.updated_at DESC`,
    )
    .all(...baseArgs) as Array<TicketRow>

  const allTickets = rows.map((r) => hydrateTicket(r, queueMap, nowMs))

  const isActive = (t: Ticket) =>
    t.status === 'open' ||
    t.status === 'in_progress' ||
    t.status === 'pending_customer'

  const counts = {
    all: allTickets.length,
    mine: allTickets.filter(
      (t) => isActive(t) && t.assigneeId === params.user.userid,
    ).length,
    unassigned: allTickets.filter((t) => isActive(t) && t.assigneeId === null)
      .length,
    slaRisk: allTickets.filter(
      (t) =>
        isActive(t) &&
        (t.slaStatus.overall === 'warning' ||
          t.slaStatus.overall === 'breached'),
    ).length,
    submitted: allTickets.filter((t) => t.requesterId === params.user.userid)
      .length,
  }

  let filtered = allTickets
  const view = params.view ?? (params.user.isAgent ? 'all' : 'submitted')
  if (view === 'mine') {
    filtered = filtered.filter(
      (t) => isActive(t) && t.assigneeId === params.user.userid,
    )
  } else if (view === 'unassigned') {
    filtered = filtered.filter((t) => isActive(t) && t.assigneeId === null)
  } else if (view === 'sla_risk') {
    filtered = filtered.filter(
      (t) =>
        isActive(t) &&
        (t.slaStatus.overall === 'warning' ||
          t.slaStatus.overall === 'breached'),
    )
  } else if (view === 'submitted') {
    filtered = filtered.filter((t) => t.requesterId === params.user.userid)
  }

  if (params.status && params.status !== 'all') {
    filtered = filtered.filter((t) => t.status === params.status)
  }
  if (params.priority && params.priority !== 'all') {
    filtered = filtered.filter((t) => t.priority === params.priority)
  }
  if (params.queueId && params.queueId !== 'all') {
    filtered = filtered.filter((t) => t.queueId === params.queueId)
  }
  if (params.keyword?.trim()) {
    const kw = params.keyword.trim().toLowerCase()
    filtered = filtered.filter(
      (t) =>
        t.ticketNo.toLowerCase().includes(kw) ||
        t.title.toLowerCase().includes(kw) ||
        t.description.toLowerCase().includes(kw) ||
        t.requesterName.toLowerCase().includes(kw) ||
        t.requesterEmail.toLowerCase().includes(kw),
    )
  }

  return {
    items: filtered,
    total: filtered.length,
    counts,
  }
}

export function getTicketById(id: string): Ticket | null {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM ticket_comments c WHERE c.ticket_id = t.id) AS comment_count
       FROM tickets t WHERE t.id = ? OR t.ticket_no = ?`,
    )
    .get(id, id) as TicketRow | undefined
  if (!row) return null
  return hydrateTicket(row, buildQueueMap())
}

export function getTicketComments(
  ticketId: string,
  includeInternal: boolean,
): Array<TicketComment> {
  const db = getDb()
  const sql = includeInternal
    ? 'SELECT * FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at ASC'
    : "SELECT * FROM ticket_comments WHERE ticket_id = ? AND visibility = 'public' ORDER BY created_at ASC"
  const rows = db.prepare(sql).all(ticketId) as Array<CommentRow>
  return rows.map(hydrateComment)
}

export function createTicket(input: {
  title: string
  description: string
  priority?: TicketPriority
  queueId?: string
  source: TicketSource
  requesterType: 'internal' | 'external'
  requesterId: number | null
  requesterName: string
  requesterEmail?: string
  requesterAvatar?: string
  assigneeId?: number | null
  assigneeName?: string
  assigneeAvatar?: string
  attachments?: Array<UploadedFileRef>
}): Ticket {
  const db = getDb()
  const queues = listQueues()
  const resolvedQueue =
    (input.queueId && getQueueById(input.queueId)) || queues[0]
  const queueId = resolvedQueue?.id ?? 'q_tech'
  const priority: TicketPriority = input.priority ?? 'normal'
  const policy = getSlaPolicy(priority)

  const id = `tkt_${crypto.randomBytes(8).toString('hex')}`
  const ticketNo = nextTicketNo()
  const trackToken = crypto.randomBytes(12).toString('base64url')
  const nowIso = new Date().toISOString()
  const { firstResponseDueAt, resolutionDueAt } = computeSlaDeadlines(
    nowIso,
    policy,
  )

  db.prepare(
    `INSERT INTO tickets (
      id, ticket_no, track_token, title, description, status, priority, queue_id,
      source, requester_type, requester_id, requester_name, requester_email, requester_avatar,
      assignee_id, assignee_name, assignee_avatar, attachments_json,
      first_response_due_at, first_responded_at, resolution_due_at, resolved_at, closed_at,
      csat_score, csat_comment, csat_submitted_at, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, 'open', ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, NULL, ?, NULL, NULL,
      NULL, '', NULL, ?, ?
    )`,
  ).run(
    id,
    ticketNo,
    trackToken,
    input.title.trim(),
    input.description.trim(),
    priority,
    queueId,
    input.source,
    input.requesterType,
    input.requesterId,
    input.requesterName.trim() || '访客',
    (input.requesterEmail ?? '').trim(),
    input.requesterAvatar ?? '',
    input.assigneeId ?? null,
    input.assigneeName ?? '',
    input.assigneeAvatar ?? '',
    JSON.stringify(input.attachments ?? []),
    firstResponseDueAt,
    resolutionDueAt,
    nowIso,
    nowIso,
  )

  return getTicketById(id)!
}

export function updateTicket(
  id: string,
  patch: {
    title?: string
    description?: string
    status?: TicketStatus
    priority?: TicketPriority
    queueId?: string
    assigneeId?: number | null
    assigneeName?: string
    assigneeAvatar?: string
  },
): Ticket | null {
  const existing = getTicketById(id)
  if (!existing) return null

  if (patch.status && !canTransitionStatus(existing.status, patch.status)) {
    throw new Error(`不允许从 ${existing.status} 流转到 ${patch.status}`)
  }

  const nowIso = new Date().toISOString()
  const nextStatus = patch.status ?? existing.status
  const nextPriority = patch.priority ?? existing.priority
  const nextQueueId = patch.queueId ?? existing.queueId

  let firstResponseDueAt = existing.firstResponseDueAt
  let resolutionDueAt = existing.resolutionDueAt
  if (patch.priority && patch.priority !== existing.priority) {
    const policy = getSlaPolicy(nextPriority)
    const deadlines = computeSlaDeadlines(existing.createdAt, policy)
    firstResponseDueAt = deadlines.firstResponseDueAt
    resolutionDueAt = deadlines.resolutionDueAt
  }

  let resolvedAt = existing.resolvedAt
  let closedAt = existing.closedAt
  if (nextStatus === 'resolved' && !resolvedAt) {
    resolvedAt = nowIso
  } else if (nextStatus === 'closed') {
    if (!resolvedAt) resolvedAt = nowIso
    if (!closedAt) closedAt = nowIso
  } else if (nextStatus === 'open' || nextStatus === 'in_progress') {
    resolvedAt = null
    closedAt = null
  }

  const assigneeId =
    patch.assigneeId !== undefined ? patch.assigneeId : existing.assigneeId
  const assigneeName =
    patch.assigneeId === null
      ? ''
      : patch.assigneeName !== undefined
        ? patch.assigneeName
        : existing.assigneeName
  const assigneeAvatar =
    patch.assigneeId === null
      ? ''
      : patch.assigneeAvatar !== undefined
        ? patch.assigneeAvatar
        : existing.assigneeAvatar ?? ''

  const db = getDb()
  db.prepare(
    `UPDATE tickets SET
      title = ?,
      description = ?,
      status = ?,
      priority = ?,
      queue_id = ?,
      assignee_id = ?,
      assignee_name = ?,
      assignee_avatar = ?,
      first_response_due_at = ?,
      resolution_due_at = ?,
      resolved_at = ?,
      closed_at = ?,
      updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.title?.trim() || existing.title,
    typeof patch.description === 'string'
      ? patch.description.trim()
      : existing.description,
    nextStatus,
    nextPriority,
    nextQueueId,
    assigneeId,
    assigneeName,
    assigneeAvatar,
    firstResponseDueAt,
    resolutionDueAt,
    resolvedAt,
    closedAt,
    nowIso,
    existing.id,
  )

  return getTicketById(existing.id)
}

export function deleteTicket(id: string): boolean {
  const db = getDb()
  const info = db
    .prepare('DELETE FROM tickets WHERE id = ? OR ticket_no = ?')
    .run(id, id)
  return info.changes > 0
}

export function listMergedFromTickets(ticketId: string): Array<MergedTicketRef> {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT id, ticket_no, title, created_at
       FROM tickets
       WHERE merged_into_id = ?
       ORDER BY created_at DESC`,
    )
    .all(ticketId) as Array<{
    id: string
    ticket_no: string
    title: string
    created_at: string
  }>
  return rows.map((r) => ({
    id: r.id,
    code: r.ticket_no,
    title: r.title,
    createdAt: r.created_at,
  }))
}

export function mergeTicketIntoTarget(params: {
  sourceId: string
  targetId: string
  operatorId: number
  operatorName: string
  operatorAvatar?: string
  publicNote?: string
}): { sourceTicket: Ticket; targetTicket: Ticket } {
  const db = getDb()

  const tx = db.transaction(() => {
    const source = getTicketById(params.sourceId)
    if (!source) {
      throw new Error('待合并的源工单不存在')
    }
    const target = getTicketById(params.targetId)
    if (!target) {
      throw new Error('目标主工单不存在')
    }
    if (source.id === target.id) {
      throw new Error('不能将工单合并到自身')
    }
    if (source.mergedIntoId) {
      throw new Error(`该工单已合并至 ${source.mergedIntoCode || source.mergedIntoId}，不可重复合并`)
    }
    if (target.mergedIntoId) {
      throw new Error(`目标工单 ${target.ticketNo} 本身已被合并，请选择有效主工单`)
    }

    const nowIso = new Date().toISOString()

    // 1. 关闭重复工单并写入 merged_into_id / merged_into_code
    db.prepare(
      `UPDATE tickets
       SET status = 'closed',
           merged_into_id = ?,
           merged_into_code = ?,
           resolved_at = COALESCE(resolved_at, ?),
           closed_at = COALESCE(closed_at, ?),
           updated_at = ?
       WHERE id = ?`,
    ).run(target.id, target.ticketNo, nowIso, nowIso, nowIso, source.id)

    // 2. 在重复工单写入公开说明（绝不泄露主工单 trackToken 或内部备注）
    const publicMsg =
      params.publicNote?.trim() ||
      `本工单已合并至主工单 ${target.ticketNo}（${target.title}）统一跟进处理。`
    db.prepare(
      `INSERT INTO ticket_comments (
        id, ticket_id, visibility, author_type, author_id, author_name, author_avatar,
        content, attachments_json, created_at
      ) VALUES (?, ?, 'public', 'agent', ?, ?, ?, ?, '[]', ?)`,
    ).run(
      `cmt_${crypto.randomBytes(8).toString('hex')}`,
      source.id,
      params.operatorId,
      params.operatorName,
      params.operatorAvatar ?? '',
      publicMsg,
      nowIso,
    )

    // 3. 在主工单写入内部备注与重复工单正文摘要
    const summaryExcerpt = source.description.trim()
      ? source.description.trim().slice(0, 600)
      : '（无详细描述）'
    const internalMsg = [
      `已合并重复工单 ${source.ticketNo}（${source.title}，提交人：${source.requesterName}）到此工单`,
      '',
      '【原工单正文摘要】',
      summaryExcerpt,
    ].join('\n')
    db.prepare(
      `INSERT INTO ticket_comments (
        id, ticket_id, visibility, author_type, author_id, author_name, author_avatar,
        content, attachments_json, created_at
      ) VALUES (?, ?, 'internal', 'agent', ?, ?, ?, ?, '[]', ?)`,
    ).run(
      `cmt_${crypto.randomBytes(8).toString('hex')}`,
      target.id,
      params.operatorId,
      params.operatorName,
      params.operatorAvatar ?? '',
      internalMsg,
      nowIso,
    )

    db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?').run(
      nowIso,
      target.id,
    )

    return {
      sourceTicket: getTicketById(source.id)!,
      targetTicket: getTicketById(target.id)!,
    }
  })

  return tx()
}

export function addTicketComment(input: {
  ticketId: string
  visibility: 'public' | 'internal'
  authorType: 'agent' | 'requester' | 'guest' | 'system'
  authorId: number | null
  authorName: string
  authorAvatar?: string
  content: string
  attachments?: Array<UploadedFileRef>
}): { comment: TicketComment; ticket: Ticket } {
  const ticket = getTicketById(input.ticketId)
  if (!ticket) {
    throw new Error('工单不存在')
  }

  const db = getDb()
  const id = `cmt_${crypto.randomBytes(8).toString('hex')}`
  const nowIso = new Date().toISOString()

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO ticket_comments (
        id, ticket_id, visibility, author_type, author_id, author_name, author_avatar,
        content, attachments_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      ticket.id,
      input.visibility,
      input.authorType,
      input.authorId,
      input.authorName.trim() || '访客',
      input.authorAvatar ?? '',
      input.content.trim(),
      JSON.stringify(input.attachments ?? []),
      nowIso,
    )

    // 坐席发出公开回复时，自动结束首次响应 SLA 计时；若状态为 open 则自动转为 in_progress
    if (input.authorType === 'agent' && input.visibility === 'public') {
      const nextStatus =
        ticket.status === 'open' ? 'in_progress' : ticket.status
      db.prepare(
        `UPDATE tickets
         SET first_responded_at = COALESCE(first_responded_at, ?),
             status = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(nowIso, nextStatus, nowIso, ticket.id)
    } else if (
      (input.authorType === 'guest' || input.authorType === 'requester') &&
      ticket.status === 'pending_customer'
    ) {
      db.prepare(
        `UPDATE tickets SET status = 'in_progress', updated_at = ? WHERE id = ?`,
      ).run(nowIso, ticket.id)
    } else {
      db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?').run(
        nowIso,
        ticket.id,
      )
    }
  })

  tx()

  const commentRow = db
    .prepare('SELECT * FROM ticket_comments WHERE id = ?')
    .get(id) as CommentRow
  return {
    comment: hydrateComment(commentRow),
    ticket: getTicketById(ticket.id)!,
  }
}

export function submitTicketCsat(
  ticketId: string,
  score: number,
  comment: string,
): Ticket | null {
  const existing = getTicketById(ticketId)
  if (!existing) return null
  if (existing.status !== 'resolved' && existing.status !== 'closed') {
    throw new Error('仅已解决或已关闭的工单支持满意度评价')
  }
  const safeScore = Math.max(1, Math.min(5, Math.round(score)))
  const nowIso = new Date().toISOString()
  const db = getDb()
  db.prepare(
    `UPDATE tickets
     SET csat_score = ?, csat_comment = ?, csat_submitted_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(safeScore, comment.trim().slice(0, 500), nowIso, nowIso, existing.id)
  return getTicketById(existing.id)
}

/** 外部公开进度视图：严格只返回 public 回复，绝不暴露 internal 备注与内部坐席 ID */
export function getPublicTicketByToken(
  token: string,
): PublicTicketView | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM tickets WHERE track_token = ?')
    .get(token.trim()) as TicketRow | undefined
  if (!row) return null
  const ticket = hydrateTicket(row, buildQueueMap())
  const publicComments = getTicketComments(ticket.id, false).map((c) => ({
    ...c,
    authorId: null,
  }))
  return {
    ticketNo: ticket.ticketNo,
    trackToken: ticket.trackToken,
    title: ticket.title,
    description: ticket.description,
    status: ticket.status,
    priority: ticket.priority,
    queueName: ticket.queueName,
    queueColor: ticket.queueColor,
    requesterName: ticket.requesterName,
    requesterEmail: ticket.requesterEmail,
    assigneeName: ticket.assigneeName || '待分配',
    attachments: ticket.attachments,
    firstResponseDueAt: ticket.firstResponseDueAt,
    firstRespondedAt: ticket.firstRespondedAt,
    resolutionDueAt: ticket.resolutionDueAt,
    resolvedAt: ticket.resolvedAt,
    closedAt: ticket.closedAt,
    csatScore: ticket.csatScore,
    csatComment: ticket.csatComment,
    csatSubmittedAt: ticket.csatSubmittedAt,
    mergedIntoCode: ticket.mergedIntoCode,
    slaStatus: ticket.slaStatus,
    comments: publicComments,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
  }
}

export function lookupPublicTicket(
  ticketNo: string,
  trackToken: string,
): PublicTicketView | null {
  const db = getDb()
  const row = db
    .prepare(
      'SELECT track_token FROM tickets WHERE UPPER(ticket_no) = UPPER(?) AND track_token = ?',
    )
    .get(ticketNo.trim(), trackToken.trim()) as { track_token: string } | undefined
  if (!row) return null
  return getPublicTicketByToken(row.track_token)
}

export function getTicketInternalIdByTrackToken(token: string): string | null {
  const db = getDb()
  const row = db
    .prepare('SELECT id FROM tickets WHERE track_token = ?')
    .get(token.trim()) as { id: string } | undefined
  return row?.id ?? null
}

/** 计算指定坐席待处理工单数（指派给自己或未分配的活跃工单） */
export function countAgentPendingTickets(agentUserId: number): number {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM tickets
       WHERE status IN ('open', 'in_progress', 'pending_customer')
         AND (assignee_id = ? OR assignee_id IS NULL)`,
    )
    .get(agentUserId) as { cnt: number }
  return row.cnt
}

export function getKnownAssigneeIds(): Array<number> {
  const db = getDb()
  const rows = db
    .prepare(
      'SELECT DISTINCT assignee_id FROM tickets WHERE assignee_id IS NOT NULL AND assignee_id > 0',
    )
    .all() as Array<{ assignee_id: number }>
  return rows.map((r) => r.assignee_id)
}

export function getAnalyticsSummary(): AnalyticsSummary {
  const db = getDb()
  const queues = listQueues()
  const queueMap = buildQueueMap()
  const nowMs = Date.now()
  const rows = db.prepare('SELECT * FROM tickets').all() as Array<TicketRow>
  const tickets = rows.map((r) => hydrateTicket(r, queueMap, nowMs))

  const totalTickets = tickets.length
  const openTickets = tickets.filter((t) => t.status === 'open').length
  const inProgressTickets = tickets.filter((t) => t.status === 'in_progress').length
  const pendingCustomerTickets = tickets.filter(
    (t) => t.status === 'pending_customer',
  ).length
  const resolvedTickets = tickets.filter((t) => t.status === 'resolved').length
  const closedTickets = tickets.filter((t) => t.status === 'closed').length
  const pendingTickets = openTickets + inProgressTickets + pendingCustomerTickets

  const slaRiskCount = tickets.filter(
    (t) =>
      (t.status === 'open' ||
        t.status === 'in_progress' ||
        t.status === 'pending_customer') &&
      (t.slaStatus.overall === 'warning' || t.slaStatus.overall === 'breached'),
  ).length

  const frEvaluated = tickets.filter(
    (t) =>
      t.slaStatus.firstResponse === 'met' ||
      t.slaStatus.firstResponse === 'breached',
  )
  const frMet = frEvaluated.filter((t) => t.slaStatus.firstResponse === 'met').length
  const firstResponseSlaRate =
    frEvaluated.length > 0 ? Math.round((frMet / frEvaluated.length) * 100) : 100

  const resEvaluated = tickets.filter(
    (t) =>
      t.slaStatus.resolution === 'met' || t.slaStatus.resolution === 'breached',
  )
  const resMet = resEvaluated.filter((t) => t.slaStatus.resolution === 'met').length
  const resolutionSlaRate =
    resEvaluated.length > 0 ? Math.round((resMet / resEvaluated.length) * 100) : 100

  const resolvedWithTime = tickets.filter((t) => t.resolvedAt)
  const avgResolutionMinutes =
    resolvedWithTime.length > 0
      ? Math.round(
          resolvedWithTime.reduce((sum, t) => {
            const diff =
              new Date(t.resolvedAt!).getTime() - new Date(t.createdAt).getTime()
            return sum + Math.max(1, diff / 60_000)
          }, 0) / resolvedWithTime.length,
        )
      : 0

  const csatList = tickets.filter((t) => typeof t.csatScore === 'number')
  const avgCsatScore =
    csatList.length > 0
      ? Math.round(
          (csatList.reduce((s, t) => s + (t.csatScore ?? 0), 0) / csatList.length) *
            10,
        ) / 10
      : null

  const byQueue = queues.map((q) => ({
    queueId: q.id,
    queueName: q.name,
    color: q.color,
    count: tickets.filter((t) => t.queueId === q.id).length,
  }))

  const priorities: Array<TicketPriority> = ['urgent', 'high', 'normal', 'low']
  const byPriority = priorities.map((p) => ({
    priority: p,
    count: tickets.filter((t) => t.priority === p).length,
  }))

  const trend7d: Array<{ date: string; created: number; resolved: number }> = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    const key = d.toISOString().slice(0, 10)
    trend7d.push({
      date: key,
      created: tickets.filter((t) => t.createdAt.slice(0, 10) === key).length,
      resolved: tickets.filter(
        (t) => t.resolvedAt && t.resolvedAt.slice(0, 10) === key,
      ).length,
    })
  }

  const workloadMap = new Map<
    number,
    {
      userid: number
      nickname: string
      avatar?: string
      activeCount: number
      resolvedCount: number
      totalCount: number
    }
  >()
  for (const t of tickets) {
    if (!t.assigneeId) continue
    const item = workloadMap.get(t.assigneeId) ?? {
      userid: t.assigneeId,
      nickname: t.assigneeName || `坐席#${t.assigneeId}`,
      avatar: t.assigneeAvatar,
      activeCount: 0,
      resolvedCount: 0,
      totalCount: 0,
    }
    item.totalCount += 1
    if (t.status === 'resolved' || t.status === 'closed') {
      item.resolvedCount += 1
    } else {
      item.activeCount += 1
    }
    workloadMap.set(t.assigneeId, item)
  }

  const agentWorkload = Array.from(workloadMap.values()).sort(
    (a, b) => b.totalCount - a.totalCount,
  )

  return {
    totalTickets,
    pendingTickets,
    openTickets,
    inProgressTickets,
    pendingCustomerTickets,
    resolvedTickets,
    closedTickets,
    slaRiskCount,
    firstResponseSlaRate,
    resolutionSlaRate,
    avgResolutionMinutes,
    avgCsatScore,
    csatCount: csatList.length,
    byQueue,
    byPriority,
    trend7d,
    agentWorkload,
  }
}

export function buildTicketsCsv(tickets: Array<Ticket>): string {
  const escape = (v: unknown) => {
    const s = String(v ?? '')
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replaceAll('"', '""')}"`
    }
    return s
  }
  const headers = [
    '工单号',
    '标题',
    '状态',
    '优先级',
    '分类队列',
    '来源',
    '提交人',
    '提交人邮箱',
    '处理坐席',
    'SLA状态',
    '首次响应时间',
    '解决时间',
    '满意度评分',
    '创建时间',
  ]
  const rows = tickets.map((t) =>
    [
      t.ticketNo,
      t.title,
      t.status,
      t.priority,
      t.queueName,
      t.source,
      t.requesterName,
      t.requesterEmail,
      t.assigneeName || '未分配',
      t.slaStatus.overall,
      t.firstRespondedAt ?? '',
      t.resolvedAt ?? '',
      t.csatScore ?? '',
      t.createdAt,
    ]
      .map(escape)
      .join(','),
  )
  return `\uFEFF${headers.join(',')}\n${rows.join('\n')}`
}
