import crypto from 'node:crypto'
import { getDb } from '#/lib/db'
import type { TicketTaskLink } from '#/lib/types'

interface TaskLinkRow {
  id: string
  ticket_id: string
  task_id: number
  task_title: string
  project_id: number | null
  project_name: string
  linked_by: number | null
  created_at: string
}

function hydrateLink(r: TaskLinkRow): TicketTaskLink {
  return {
    id: r.id,
    ticketId: r.ticket_id,
    taskId: r.task_id,
    taskTitle: r.task_title,
    projectId: r.project_id,
    projectName: r.project_name,
    linkedBy: r.linked_by,
    createdAt: r.created_at,
  }
}

export function listTicketTaskLinks(ticketId: string): Array<TicketTaskLink> {
  const db = getDb()
  const rows = db
    .prepare(
      'SELECT * FROM ticket_task_links WHERE ticket_id = ? ORDER BY created_at DESC',
    )
    .all(ticketId) as Array<TaskLinkRow>
  return rows.map(hydrateLink)
}

export function linkTicketTask(input: {
  ticketId: string
  taskId: number
  taskTitle: string
  projectId: number | null
  projectName: string
  linkedBy: number | null
}): { link: TicketTaskLink; created: boolean } {
  const db = getDb()
  const existing = db
    .prepare(
      'SELECT * FROM ticket_task_links WHERE ticket_id = ? AND task_id = ?',
    )
    .get(input.ticketId, input.taskId) as TaskLinkRow | undefined

  if (existing) {
    db.prepare(
      'UPDATE ticket_task_links SET task_title = ?, project_id = ?, project_name = ? WHERE id = ?',
    ).run(input.taskTitle, input.projectId, input.projectName, existing.id)
    const refreshed = db
      .prepare('SELECT * FROM ticket_task_links WHERE id = ?')
      .get(existing.id) as TaskLinkRow
    return { link: hydrateLink(refreshed), created: false }
  }

  const id = `ttl_${crypto.randomBytes(8).toString('hex')}`
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO ticket_task_links (
      id, ticket_id, task_id, task_title, project_id, project_name, linked_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.ticketId,
    input.taskId,
    input.taskTitle,
    input.projectId,
    input.projectName,
    input.linkedBy,
    now,
  )
  const row = db
    .prepare('SELECT * FROM ticket_task_links WHERE id = ?')
    .get(id) as TaskLinkRow
  return { link: hydrateLink(row), created: true }
}

export function unlinkTicketTask(ticketId: string, taskId: number): boolean {
  const db = getDb()
  const info = db
    .prepare('DELETE FROM ticket_task_links WHERE ticket_id = ? AND task_id = ?')
    .run(ticketId, taskId)
  return info.changes > 0
}
