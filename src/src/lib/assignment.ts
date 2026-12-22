import { getConfiguredAgentIds } from '#/lib/auth'
import { getDb } from '#/lib/db'
import { getKnownAdminAgentIds } from '#/lib/repo/settings'
import type { QueueAssignMode } from '#/lib/types'

export const ASSIGN_STRATEGY_LABEL: Record<
  Exclude<QueueAssignMode, 'manual'>,
  string
> = {
  round_robin: '轮询分派',
  least_loaded: '最闲坐席优先',
}

function normalizeCandidates(ids: Array<number>): Array<number> {
  const set = new Set<number>()
  for (const raw of ids) {
    const n = Number(raw)
    if (Number.isInteger(n) && n > 0) set.add(n)
  }
  return Array.from(set).sort((a, b) => a - b)
}

/**
 * 纯函数：轮询分派（Round-Robin）
 * 按升序候选列表，找到 lastAssignedUserId 之后的下一位并循环回绕。
 */
export function pickRoundRobin(
  candidates: Array<number>,
  lastAssignedUserId: number | null,
): number | null {
  const sorted = normalizeCandidates(candidates)
  if (sorted.length === 0) return null
  if (lastAssignedUserId === null) return sorted[0]

  const idx = sorted.indexOf(lastAssignedUserId)
  if (idx < 0) {
    const nextGreater = sorted.find((id) => id > lastAssignedUserId)
    return nextGreater ?? sorted[0]
  }
  return sorted[(idx + 1) % sorted.length]
}

/**
 * 纯函数：最闲坐席优先（Least-Loaded）
 * 优先选择活跃工单数最少的坐席；负载相同时按轮询顺序稳定打破平局。
 */
export function pickLeastLoaded(
  candidates: Array<number>,
  loadCounts: Map<number, number>,
  lastAssignedUserId: number | null,
): number | null {
  const sorted = normalizeCandidates(candidates)
  if (sorted.length === 0) return null

  let minLoad = Number.POSITIVE_INFINITY
  for (const uid of sorted) {
    const load = loadCounts.get(uid) ?? 0
    if (load < minLoad) minLoad = load
  }

  const tied = sorted.filter((uid) => (loadCounts.get(uid) ?? 0) === minLoad)
  if (tied.length === 1) return tied[0]
  return pickRoundRobin(tied, lastAssignedUserId)
}

export interface AutoAssignResult {
  assigneeId: number
  strategy: Exclude<QueueAssignMode, 'manual'>
}

function parseAgentUserIds(raw: string): Array<number> {
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? normalizeCandidates(arr as Array<number>) : []
  } catch {
    return []
  }
}

/**
 * 在 SQLite 事务中执行队列自动分派并原子更新游标 `queues.last_assigned_user_id`。
 */
export function autoAssignForQueue(queueId: string): AutoAssignResult | null {
  const db = getDb()

  const tx = db.transaction((): AutoAssignResult | null => {
    const row = db
      .prepare(
        'SELECT id, assign_mode, agent_user_ids, last_assigned_user_id FROM queues WHERE id = ?',
      )
      .get(queueId) as
      | {
          id: string
          assign_mode: QueueAssignMode
          agent_user_ids: string
          last_assigned_user_id: number | null
        }
      | undefined

    if (!row || row.assign_mode === 'manual') return null

    const queueAgents = parseAgentUserIds(row.agent_user_ids)
    const candidates =
      queueAgents.length > 0
        ? queueAgents
        : normalizeCandidates([
            ...getConfiguredAgentIds(),
            ...getKnownAdminAgentIds(),
          ])

    if (candidates.length === 0) return null

    let picked: number | null = null
    if (row.assign_mode === 'round_robin') {
      picked = pickRoundRobin(candidates, row.last_assigned_user_id)
    } else if (row.assign_mode === 'least_loaded') {
      const loadRows = db
        .prepare(
          `SELECT assignee_id, COUNT(*) AS cnt
           FROM tickets
           WHERE status IN ('open', 'in_progress', 'pending_customer')
             AND assignee_id IS NOT NULL
           GROUP BY assignee_id`,
        )
        .all() as Array<{ assignee_id: number; cnt: number }>
      const loadMap = new Map<number, number>()
      for (const lr of loadRows) {
        loadMap.set(lr.assignee_id, lr.cnt)
      }
      picked = pickLeastLoaded(candidates, loadMap, row.last_assigned_user_id)
    }

    if (!picked) return null

    db.prepare('UPDATE queues SET last_assigned_user_id = ? WHERE id = ?').run(
      picked,
      row.id,
    )

    return {
      assigneeId: picked,
      strategy: row.assign_mode,
    }
  })

  return tx()
}
