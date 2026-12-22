import { ASSIGN_STRATEGY_LABEL } from '#/lib/assignment'
import { getConfiguredAgentIds } from '#/lib/auth'
import { getDb } from '#/lib/db'
import {
  buildOpenTicketCard,
  notifyUser,
  syncUserBadge,
} from '#/lib/dootask-server'
import { getKnownAdminAgentIds } from '#/lib/repo/settings'
import {
  countAgentPendingTickets,
  getKnownAssigneeIds,
} from '#/lib/repo/tickets'
import { evaluateTicketSla, formatDurationMs } from '#/lib/sla'
import type { Ticket, TicketPriority, TicketStatus } from '#/lib/types'

const PRIORITY_LABEL: Record<TicketPriority, string> = {
  urgent: 'P0 紧急',
  high: 'P1 高',
  normal: 'P2 中',
  low: 'P3 低',
}

function getAlertRecipients(ticket: {
  assigneeId: number | null
}): Array<number> {
  if (ticket.assigneeId && ticket.assigneeId > 0) {
    return [ticket.assigneeId]
  }
  const merged = new Set<number>([
    ...getConfiguredAgentIds(),
    ...getKnownAdminAgentIds(),
  ])
  if (merged.size > 0) return Array.from(merged).slice(0, 15)
  const known = getKnownAssigneeIds()
  return known.slice(0, 15)
}

export async function refreshAllAgentBadges(
  extraUserIds: Array<number> = [],
): Promise<void> {
  const ids = new Set<number>([
    ...getConfiguredAgentIds(),
    ...getKnownAdminAgentIds(),
    ...getKnownAssigneeIds(),
    ...extraUserIds.filter((id) => Number.isInteger(id) && id > 0),
  ])
  for (const uid of ids) {
    try {
      const cnt = countAgentPendingTickets(uid)
      await syncUserBadge(uid, cnt)
    } catch {
      // ignore badge sync errors
    }
  }
}

export async function notifyNewTicket(
  ticket: Ticket,
  operatorToken: string | null = null,
): Promise<void> {
  const recipients = getAlertRecipients(ticket)
  if (recipients.length === 0) return

  const sourceLabel = ticket.source === 'portal' ? '外部自助门户' : '内部提单'
  const md = [
    `**【新工单】${ticket.ticketNo} ${ticket.title}**`,
    `- **优先级**：${PRIORITY_LABEL[ticket.priority]}`,
    `- **分类队列**：${ticket.queueName}`,
    `- **提交人**：${ticket.requesterName}（${sourceLabel}）`,
    '',
    buildOpenTicketCard(ticket.id, '立即查看并受理'),
  ].join('\n')

  for (const uid of recipients) {
    if (ticket.requesterId && uid === ticket.requesterId && !ticket.assigneeId) {
      continue
    }
    await notifyUser(uid, md, operatorToken)
  }
  await refreshAllAgentBadges(recipients)
}

export async function notifyAutoAssignedTicket(
  ticket: Ticket,
  strategy: 'round_robin' | 'least_loaded',
  operatorToken: string | null = null,
): Promise<void> {
  if (!ticket.assigneeId) return
  const sourceLabel = ticket.source === 'portal' ? '外部自助门户' : '内部提单'
  const md = [
    `**【新工单已自动分派】${ticket.ticketNo} ${ticket.title}**`,
    `- **分派策略**：${ASSIGN_STRATEGY_LABEL[strategy]}`,
    `- **优先级**：${PRIORITY_LABEL[ticket.priority]}`,
    `- **分类队列**：${ticket.queueName}`,
    `- **提交人**：${ticket.requesterName}（${sourceLabel}）`,
    '',
    buildOpenTicketCard(ticket.id, '立即查看并受理'),
  ].join('\n')

  await notifyUser(ticket.assigneeId, md, operatorToken)
  await refreshAllAgentBadges([ticket.assigneeId])
}

export async function notifyTicketAssigned(
  ticket: Ticket,
  operatorName: string,
  operatorToken: string | null = null,
): Promise<void> {
  if (!ticket.assigneeId) return
  const md = [
    `**【工单指派】${ticket.ticketNo} ${ticket.title}**`,
    `- **指派人**：${operatorName}`,
    `- **优先级**：${PRIORITY_LABEL[ticket.priority]}`,
    `- **分类队列**：${ticket.queueName}`,
    '',
    buildOpenTicketCard(ticket.id, '打开工单详情'),
  ].join('\n')

  await notifyUser(ticket.assigneeId, md, operatorToken)
  await refreshAllAgentBadges([ticket.assigneeId])
}

export async function notifyGuestFollowUp(
  ticket: Ticket,
  guestName: string,
  preview: string,
): Promise<void> {
  const recipients = getAlertRecipients(ticket)
  if (recipients.length === 0) return

  const snippet = preview.trim().slice(0, 120)
  const md = [
    `**【客户追问】${ticket.ticketNo} ${ticket.title}**`,
    `- **追问人**：${guestName}`,
    `- **追问内容**：${snippet}`,
    '',
    buildOpenTicketCard(ticket.id, '查看并回复客户'),
  ].join('\n')

  for (const uid of recipients) {
    await notifyUser(uid, md, null)
  }
  await refreshAllAgentBadges(recipients)
}

interface ScanTicketRow {
  id: string
  ticket_no: string
  title: string
  status: TicketStatus
  priority: TicketPriority
  assignee_id: number | null
  created_at: string
  first_response_due_at: string
  first_responded_at: string | null
  resolution_due_at: string
  resolved_at: string | null
  sla_fr_warned_at: string | null
  sla_fr_breached_at: string | null
  sla_res_warned_at: string | null
  sla_res_breached_at: string | null
}

/**
 * 每分钟扫描处于 open / in_progress 的工单：
 * - 首次响应或解决 SLA 剩余 <= 20% 时发送一次预警
 * - 已超时时发送一次超时告警
 * 去重标记持久化在 tickets.sla_*_at 字段中。
 */
export async function runSlaScan(
  nowMs = Date.now(),
): Promise<{ scanned: number; warnings: number; breaches: number }> {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT id, ticket_no, title, status, priority, assignee_id,
              created_at, first_response_due_at, first_responded_at,
              resolution_due_at, resolved_at,
              sla_fr_warned_at, sla_fr_breached_at,
              sla_res_warned_at, sla_res_breached_at
       FROM tickets
       WHERE status IN ('open', 'in_progress')`,
    )
    .all() as Array<ScanTicketRow>

  const nowIso = new Date(nowMs).toISOString()
  let warnings = 0
  let breaches = 0

  for (const row of rows) {
    const sla = evaluateTicketSla(
      {
        status: row.status,
        createdAt: row.created_at,
        firstResponseDueAt: row.first_response_due_at,
        firstRespondedAt: row.first_responded_at,
        resolutionDueAt: row.resolution_due_at,
        resolvedAt: row.resolved_at,
      },
      nowMs,
    )

    const recipients = getAlertRecipients({ assigneeId: row.assignee_id })

    // 1. 首次响应超时
    if (
      !row.first_responded_at &&
      sla.firstResponse === 'breached' &&
      !row.sla_fr_breached_at
    ) {
      db.prepare('UPDATE tickets SET sla_fr_breached_at = ? WHERE id = ?').run(
        nowIso,
        row.id,
      )
      breaches += 1
      const overdue = formatDurationMs(
        nowMs - new Date(row.first_response_due_at).getTime(),
      )
      const md = [
        `**【SLA 告警】${row.ticket_no} 首次响应已超时**`,
        `- **工单标题**：${row.title}`,
        `- **优先级**：${PRIORITY_LABEL[row.priority]}`,
        `- **超时时长**：已超时 ${overdue}`,
        '',
        buildOpenTicketCard(row.id, '立即处理工单'),
      ].join('\n')
      for (const uid of recipients) {
        await notifyUser(uid, md, null)
      }
    } else if (
      !row.first_responded_at &&
      sla.firstResponse === 'warning' &&
      !row.sla_fr_warned_at
    ) {
      db.prepare('UPDATE tickets SET sla_fr_warned_at = ? WHERE id = ?').run(
        nowIso,
        row.id,
      )
      warnings += 1
      const left = formatDurationMs(
        new Date(row.first_response_due_at).getTime() - nowMs,
      )
      const md = [
        `**【SLA 告警】${row.ticket_no} 首次响应即将超时**`,
        `- **工单标题**：${row.title}`,
        `- **优先级**：${PRIORITY_LABEL[row.priority]}`,
        `- **剩余时间**：约 ${left}`,
        '',
        buildOpenTicketCard(row.id, '前往回复工单'),
      ].join('\n')
      for (const uid of recipients) {
        await notifyUser(uid, md, null)
      }
    }

    // 2. 解决 SLA 超时 / 预警
    if (
      !row.resolved_at &&
      sla.resolution === 'breached' &&
      !row.sla_res_breached_at
    ) {
      db.prepare('UPDATE tickets SET sla_res_breached_at = ? WHERE id = ?').run(
        nowIso,
        row.id,
      )
      breaches += 1
      const overdue = formatDurationMs(
        nowMs - new Date(row.resolution_due_at).getTime(),
      )
      const md = [
        `**【SLA 告警】${row.ticket_no} 解决时限已超时**`,
        `- **工单标题**：${row.title}`,
        `- **优先级**：${PRIORITY_LABEL[row.priority]}`,
        `- **超时时长**：已超时 ${overdue}`,
        '',
        buildOpenTicketCard(row.id, '立即处理工单'),
      ].join('\n')
      for (const uid of recipients) {
        await notifyUser(uid, md, null)
      }
    } else if (
      !row.resolved_at &&
      sla.resolution === 'warning' &&
      !row.sla_res_warned_at
    ) {
      db.prepare('UPDATE tickets SET sla_res_warned_at = ? WHERE id = ?').run(
        nowIso,
        row.id,
      )
      warnings += 1
      const left = formatDurationMs(
        new Date(row.resolution_due_at).getTime() - nowMs,
      )
      const md = [
        `**【SLA 告警】${row.ticket_no} 解决时限即将超时**`,
        `- **工单标题**：${row.title}`,
        `- **优先级**：${PRIORITY_LABEL[row.priority]}`,
        `- **剩余时间**：约 ${left}`,
        '',
        buildOpenTicketCard(row.id, '立即处理工单'),
      ].join('\n')
      for (const uid of recipients) {
        await notifyUser(uid, md, null)
      }
    }
  }

  if (warnings > 0 || breaches > 0) {
    await refreshAllAgentBadges()
  }

  return { scanned: rows.length, warnings, breaches }
}
