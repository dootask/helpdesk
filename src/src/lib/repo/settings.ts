import crypto from 'node:crypto'
import { getDb } from '#/lib/db'
import { DEFAULT_SLA_POLICIES } from '#/lib/sla'
import type {
  CannedResponse,
  PortalSettings,
  QueueItem,
  SlaPolicy,
  TicketPriority,
} from '#/lib/types'

export interface BotConfig {
  userid: number | null
  token: string | null
  name: string
}

export function getBotConfig(): BotConfig {
  const db = getDb()
  const row = db
    .prepare("SELECT value FROM sys_settings WHERE key = 'bot_config'")
    .get() as { value: string } | undefined
  if (!row) return { userid: null, token: null, name: '工单中心' }
  try {
    const parsed = JSON.parse(row.value) as Partial<BotConfig>
    return {
      userid: typeof parsed.userid === 'number' ? parsed.userid : null,
      token: typeof parsed.token === 'string' && parsed.token ? parsed.token : null,
      name: typeof parsed.name === 'string' && parsed.name ? parsed.name : '工单中心',
    }
  } catch {
    return { userid: null, token: null, name: '工单中心' }
  }
}

export function setBotConfig(cfg: BotConfig): void {
  const db = getDb()
  db.prepare(
    "INSERT OR REPLACE INTO sys_settings (key, value) VALUES ('bot_config', ?)",
  ).run(JSON.stringify(cfg))
}

/** 读取已访问过工作台的默认坐席/管理员 userid 列表（HELPDESK_AGENT_USER_IDS 留空时的兜底通知收件人） */
export function getKnownAdminAgentIds(): Array<number> {
  const db = getDb()
  const row = db
    .prepare("SELECT value FROM sys_settings WHERE key = 'known_admin_agent_ids'")
    .get() as { value: string } | undefined
  if (!row) return []
  try {
    const parsed = JSON.parse(row.value)
    if (!Array.isArray(parsed)) return []
    const unique = new Set<number>()
    for (const v of parsed) {
      const id = Number(v)
      if (Number.isInteger(id) && id > 0) unique.add(id)
    }
    return Array.from(unique)
  } catch {
    return []
  }
}

export function recordKnownAdminAgentId(userid: number): void {
  if (!Number.isInteger(userid) || userid <= 0) return
  const existing = getKnownAdminAgentIds()
  if (existing.includes(userid)) return
  const next = [...existing, userid].slice(-30)
  const db = getDb()
  db.prepare(
    "INSERT OR REPLACE INTO sys_settings (key, value) VALUES ('known_admin_agent_ids', ?)",
  ).run(JSON.stringify(next))
}

export function getPortalSettings(): PortalSettings {
  const db = getDb()
  const row = db
    .prepare("SELECT value FROM sys_settings WHERE key = 'portal_settings'")
    .get() as { value: string } | undefined
  const defaults: PortalSettings = {
    enabled: true,
    title: '自助服务与工单提交门户',
    subtitle: '无需登录即可提交支持请求，并通过专属查询码实时跟踪处理进展。',
    defaultQueueId: 'q_tech',
  }
  if (!row) return defaults
  try {
    const parsed = JSON.parse(row.value) as Partial<PortalSettings>
    return {
      enabled: parsed.enabled !== false,
      title: parsed.title?.trim() || defaults.title,
      subtitle: parsed.subtitle?.trim() || defaults.subtitle,
      defaultQueueId: parsed.defaultQueueId || defaults.defaultQueueId,
    }
  } catch {
    return defaults
  }
}

export function updatePortalSettings(patch: Partial<PortalSettings>): PortalSettings {
  const current = getPortalSettings()
  const next: PortalSettings = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    title: typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim() : current.title,
    subtitle: typeof patch.subtitle === 'string' ? patch.subtitle.trim() : current.subtitle,
    defaultQueueId: patch.defaultQueueId || current.defaultQueueId,
  }
  const db = getDb()
  db.prepare(
    "INSERT OR REPLACE INTO sys_settings (key, value) VALUES ('portal_settings', ?)",
  ).run(JSON.stringify(next))
  return next
}

// ---- Queues ----

export function listQueues(): Array<QueueItem> {
  const db = getDb()
  const rows = db
    .prepare('SELECT * FROM queues ORDER BY sort_order ASC, created_at ASC')
    .all() as Array<{
    id: string
    name: string
    description: string
    color: string
    sort_order: number
    created_at: string
  }>
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    color: r.color,
    sortOrder: r.sort_order,
    createdAt: r.created_at,
  }))
}

export function getQueueById(id: string): QueueItem | null {
  const db = getDb()
  const r = db.prepare('SELECT * FROM queues WHERE id = ?').get(id) as
    | {
        id: string
        name: string
        description: string
        color: string
        sort_order: number
        created_at: string
      }
    | undefined
  if (!r) return null
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    color: r.color,
    sortOrder: r.sort_order,
    createdAt: r.created_at,
  }
}

export function createQueue(input: {
  name: string
  description?: string
  color?: string
}): QueueItem {
  const db = getDb()
  const id = `q_${crypto.randomBytes(6).toString('hex')}`
  const now = new Date().toISOString()
  const maxOrder = (
    db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM queues').get() as {
      m: number
    }
  ).m
  const item: QueueItem = {
    id,
    name: input.name.trim(),
    description: (input.description ?? '').trim(),
    color: input.color?.trim() || '#84C56A',
    sortOrder: maxOrder + 1,
    createdAt: now,
  }
  db.prepare(
    'INSERT INTO queues (id, name, description, color, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(item.id, item.name, item.description, item.color, item.sortOrder, item.createdAt)
  return item
}

export function updateQueue(
  id: string,
  patch: { name?: string; description?: string; color?: string },
): QueueItem | null {
  const existing = getQueueById(id)
  if (!existing) return null
  const next: QueueItem = {
    ...existing,
    name: patch.name?.trim() || existing.name,
    description:
      typeof patch.description === 'string'
        ? patch.description.trim()
        : existing.description,
    color: patch.color?.trim() || existing.color,
  }
  const db = getDb()
  db.prepare(
    'UPDATE queues SET name = ?, description = ?, color = ? WHERE id = ?',
  ).run(next.name, next.description, next.color, id)
  return next
}

export function deleteQueue(id: string): boolean {
  const db = getDb()
  const total = (
    db.prepare('SELECT COUNT(*) AS cnt FROM queues').get() as { cnt: number }
  ).cnt
  if (total <= 1) {
    throw new Error('至少需要保留一个分类队列')
  }
  const fallback = db
    .prepare('SELECT id FROM queues WHERE id != ? ORDER BY sort_order ASC LIMIT 1')
    .get(id) as { id: string } | undefined
  if (!fallback) return false

  const tx = db.transaction(() => {
    db.prepare('UPDATE tickets SET queue_id = ? WHERE queue_id = ?').run(
      fallback.id,
      id,
    )
    const info = db.prepare('DELETE FROM queues WHERE id = ?').run(id)
    return info.changes > 0
  })
  return tx()
}

// ---- SLA Policies ----

export function listSlaPolicies(): Array<SlaPolicy> {
  const db = getDb()
  const rows = db.prepare('SELECT * FROM sla_policies').all() as Array<{
    priority: TicketPriority
    first_response_minutes: number
    resolution_minutes: number
  }>
  const map = new Map<TicketPriority, SlaPolicy>()
  for (const r of rows) {
    map.set(r.priority, {
      priority: r.priority,
      firstResponseMinutes: r.first_response_minutes,
      resolutionMinutes: r.resolution_minutes,
    })
  }
  const order: Array<TicketPriority> = ['urgent', 'high', 'normal', 'low']
  return order.map((p) => map.get(p) ?? DEFAULT_SLA_POLICIES[p])
}

export function getSlaPolicy(priority: TicketPriority): SlaPolicy {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM sla_policies WHERE priority = ?')
    .get(priority) as
    | {
        priority: TicketPriority
        first_response_minutes: number
        resolution_minutes: number
      }
    | undefined
  if (!row) return DEFAULT_SLA_POLICIES[priority]
  return {
    priority: row.priority,
    firstResponseMinutes: row.first_response_minutes,
    resolutionMinutes: row.resolution_minutes,
  }
}

export function updateSlaPolicies(policies: Array<SlaPolicy>): Array<SlaPolicy> {
  const db = getDb()
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO sla_policies (priority, first_response_minutes, resolution_minutes)
    VALUES (?, ?, ?)
  `)
  const tx = db.transaction(() => {
    for (const p of policies) {
      const fr = Math.max(5, Math.min(43200, Math.round(p.firstResponseMinutes)))
      const res = Math.max(fr, Math.min(129600, Math.round(p.resolutionMinutes)))
      stmt.run(p.priority, fr, res)
    }
  })
  tx()
  return listSlaPolicies()
}

// ---- Canned Responses ----

export function listCannedResponses(): Array<CannedResponse> {
  const db = getDb()
  const rows = db
    .prepare('SELECT * FROM canned_responses ORDER BY created_at DESC')
    .all() as Array<{
    id: string
    title: string
    content: string
    category: string
    created_at: string
  }>
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    content: r.content,
    category: r.category,
    createdAt: r.created_at,
  }))
}

export function createCannedResponse(input: {
  title: string
  content: string
  category?: string
}): CannedResponse {
  const db = getDb()
  const id = `cr_${crypto.randomBytes(6).toString('hex')}`
  const now = new Date().toISOString()
  const item: CannedResponse = {
    id,
    title: input.title.trim(),
    content: input.content.trim(),
    category: input.category?.trim() || '通用',
    createdAt: now,
  }
  db.prepare(
    'INSERT INTO canned_responses (id, title, content, category, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(item.id, item.title, item.content, item.category, item.createdAt)
  return item
}

export function updateCannedResponse(
  id: string,
  patch: { title?: string; content?: string; category?: string },
): CannedResponse | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM canned_responses WHERE id = ?')
    .get(id) as
    | {
        id: string
        title: string
        content: string
        category: string
        created_at: string
      }
    | undefined
  if (!row) return null
  const next: CannedResponse = {
    id: row.id,
    title: patch.title?.trim() || row.title,
    content: patch.content?.trim() || row.content,
    category: patch.category?.trim() || row.category,
    createdAt: row.created_at,
  }
  db.prepare(
    'UPDATE canned_responses SET title = ?, content = ?, category = ? WHERE id = ?',
  ).run(next.title, next.content, next.category, id)
  return next
}

export function deleteCannedResponse(id: string): boolean {
  const db = getDb()
  const info = db.prepare('DELETE FROM canned_responses WHERE id = ?').run(id)
  return info.changes > 0
}
