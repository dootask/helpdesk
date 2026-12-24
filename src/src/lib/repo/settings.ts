import crypto from 'node:crypto'
import { getDb } from '#/lib/db'
import { DEFAULT_SLA_POLICIES } from '#/lib/sla'
import type {
  CannedResponse,
  PortalSettings,
  QueueAssignMode,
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
    logoUrl: '',
  }
  if (!row) return defaults
  try {
    const parsed = JSON.parse(row.value) as Partial<PortalSettings>
    return {
      enabled: parsed.enabled !== false,
      title: parsed.title?.trim() || defaults.title,
      subtitle: parsed.subtitle?.trim() || defaults.subtitle,
      defaultQueueId: parsed.defaultQueueId || defaults.defaultQueueId,
      logoUrl: typeof parsed.logoUrl === 'string' ? parsed.logoUrl.trim() : '',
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
    logoUrl:
      typeof patch.logoUrl === 'string' ? patch.logoUrl.trim() : current.logoUrl,
  }
  const db = getDb()
  db.prepare(
    "INSERT OR REPLACE INTO sys_settings (key, value) VALUES ('portal_settings', ?)",
  ).run(JSON.stringify(next))
  return next
}

// ---- Queues ----

const VALID_ASSIGN_MODES = new Set<QueueAssignMode>([
  'manual',
  'round_robin',
  'least_loaded',
])

interface QueueRow {
  id: string
  name: string
  description: string
  color: string
  sort_order: number
  assign_mode?: string
  agent_user_ids?: string
  last_assigned_user_id?: number | null
  created_at: string
}

function normalizeAgentIds(raw: unknown): Array<number> {
  if (!Array.isArray(raw)) return []
  const set = new Set<number>()
  for (const v of raw) {
    const n = Number(v)
    if (Number.isInteger(n) && n > 0) set.add(n)
  }
  return Array.from(set)
}

function hydrateQueue(r: QueueRow): QueueItem {
  const rawMode = (r.assign_mode || 'manual') as QueueAssignMode
  const assignMode: QueueAssignMode = VALID_ASSIGN_MODES.has(rawMode)
    ? rawMode
    : 'manual'
  let agentUserIds: Array<number> = []
  try {
    agentUserIds = normalizeAgentIds(JSON.parse(r.agent_user_ids || '[]'))
  } catch {
    agentUserIds = []
  }
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    color: r.color,
    sortOrder: r.sort_order,
    assignMode,
    agentUserIds,
    lastAssignedUserId:
      typeof r.last_assigned_user_id === 'number'
        ? r.last_assigned_user_id
        : null,
    createdAt: r.created_at,
  }
}

export function listQueues(): Array<QueueItem> {
  const db = getDb()
  const rows = db
    .prepare('SELECT * FROM queues ORDER BY sort_order ASC, created_at ASC')
    .all() as Array<QueueRow>
  return rows.map(hydrateQueue)
}

export function getQueueById(id: string): QueueItem | null {
  const db = getDb()
  const r = db.prepare('SELECT * FROM queues WHERE id = ?').get(id) as
    | QueueRow
    | undefined
  if (!r) return null
  return hydrateQueue(r)
}

export function createQueue(input: {
  name: string
  description?: string
  color?: string
  assignMode?: QueueAssignMode
  agentUserIds?: Array<number>
}): QueueItem {
  const db = getDb()
  const id = `q_${crypto.randomBytes(6).toString('hex')}`
  const now = new Date().toISOString()
  const maxOrder = (
    db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM queues').get() as {
      m: number
    }
  ).m
  const assignMode: QueueAssignMode =
    input.assignMode && VALID_ASSIGN_MODES.has(input.assignMode)
      ? input.assignMode
      : 'manual'
  const agentUserIds = normalizeAgentIds(input.agentUserIds ?? [])
  const item: QueueItem = {
    id,
    name: input.name.trim(),
    description: (input.description ?? '').trim(),
    color: input.color?.trim() || '#84C56A',
    sortOrder: maxOrder + 1,
    assignMode,
    agentUserIds,
    lastAssignedUserId: null,
    createdAt: now,
  }
  db.prepare(
    `INSERT INTO queues (
      id, name, description, color, sort_order, assign_mode, agent_user_ids, last_assigned_user_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).run(
    item.id,
    item.name,
    item.description,
    item.color,
    item.sortOrder,
    item.assignMode,
    JSON.stringify(item.agentUserIds),
    item.createdAt,
  )
  return item
}

export function updateQueue(
  id: string,
  patch: {
    name?: string
    description?: string
    color?: string
    assignMode?: QueueAssignMode
    agentUserIds?: Array<number>
  },
): QueueItem | null {
  const existing = getQueueById(id)
  if (!existing) return null
  const assignMode: QueueAssignMode =
    patch.assignMode && VALID_ASSIGN_MODES.has(patch.assignMode)
      ? patch.assignMode
      : existing.assignMode
  const agentUserIds =
    patch.agentUserIds !== undefined
      ? normalizeAgentIds(patch.agentUserIds)
      : existing.agentUserIds

  const next: QueueItem = {
    ...existing,
    name: patch.name?.trim() || existing.name,
    description:
      typeof patch.description === 'string'
        ? patch.description.trim()
        : existing.description,
    color: patch.color?.trim() || existing.color,
    assignMode,
    agentUserIds,
  }
  const db = getDb()
  db.prepare(
    `UPDATE queues
     SET name = ?, description = ?, color = ?, assign_mode = ?, agent_user_ids = ?
     WHERE id = ?`,
  ).run(
    next.name,
    next.description,
    next.color,
    next.assignMode,
    JSON.stringify(next.agentUserIds),
    id,
  )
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
