import crypto from 'node:crypto'
import { getDb } from '#/lib/db'
import type { FaqArticle } from '#/lib/types'

interface FaqRow {
  id: string
  title: string
  content: string
  keywords: string
  queue_id: string | null
  published: number
  helpful_count: number
  usage_count: number
  updated_by: number | null
  created_at: string
  updated_at: string
}

function hydrateFaq(r: FaqRow): FaqArticle {
  return {
    id: r.id,
    title: r.title,
    content: r.content,
    keywords: r.keywords,
    queueId: r.queue_id,
    published: Number(r.published) === 1,
    helpfulCount: Number(r.helpful_count ?? 0),
    usageCount: Number(r.usage_count ?? 0),
    updatedBy: r.updated_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

export function listFaqs(options?: { publishedOnly?: boolean }): Array<FaqArticle> {
  const db = getDb()
  const sql = options?.publishedOnly
    ? 'SELECT * FROM faq_articles WHERE published = 1 ORDER BY helpful_count DESC, updated_at DESC'
    : 'SELECT * FROM faq_articles ORDER BY updated_at DESC'
  const rows = db.prepare(sql).all() as Array<FaqRow>
  return rows.map(hydrateFaq)
}

export function getFaqById(id: string): FaqArticle | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM faq_articles WHERE id = ?')
    .get(id) as FaqRow | undefined
  return row ? hydrateFaq(row) : null
}

export function createFaq(input: {
  title: string
  content: string
  keywords?: string
  queueId?: string | null
  published?: boolean
  updatedBy?: number | null
}): FaqArticle {
  const db = getDb()
  const id = `faq_${crypto.randomBytes(6).toString('hex')}`
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO faq_articles (
      id, title, content, keywords, queue_id, published, helpful_count, usage_count, updated_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
  ).run(
    id,
    input.title.trim(),
    input.content.trim(),
    (input.keywords ?? '').trim(),
    input.queueId || null,
    input.published === false ? 0 : 1,
    input.updatedBy ?? null,
    now,
    now,
  )
  return getFaqById(id)!
}

export function updateFaq(
  id: string,
  patch: {
    title?: string
    content?: string
    keywords?: string
    queueId?: string | null
    published?: boolean
    updatedBy?: number | null
  },
): FaqArticle | null {
  const existing = getFaqById(id)
  if (!existing) return null
  const now = new Date().toISOString()
  const db = getDb()
  db.prepare(
    `UPDATE faq_articles
     SET title = ?, content = ?, keywords = ?, queue_id = ?, published = ?, updated_by = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.title?.trim() || existing.title,
    typeof patch.content === 'string' && patch.content.trim()
      ? patch.content.trim()
      : existing.content,
    typeof patch.keywords === 'string' ? patch.keywords.trim() : existing.keywords,
    patch.queueId !== undefined ? patch.queueId : existing.queueId,
    typeof patch.published === 'boolean'
      ? patch.published
        ? 1
        : 0
      : existing.published
        ? 1
        : 0,
    patch.updatedBy ?? existing.updatedBy,
    now,
    id,
  )
  return getFaqById(id)
}

export function deleteFaq(id: string): boolean {
  const db = getDb()
  const info = db.prepare('DELETE FROM faq_articles WHERE id = ?').run(id)
  return info.changes > 0
}

export function incrementFaqHelpful(id: string): FaqArticle | null {
  const existing = getFaqById(id)
  if (!existing || !existing.published) return null
  const db = getDb()
  db.prepare(
    'UPDATE faq_articles SET helpful_count = helpful_count + 1 WHERE id = ? AND published = 1',
  ).run(id)
  return getFaqById(id)
}

export function incrementFaqUsage(id: string): FaqArticle | null {
  const existing = getFaqById(id)
  if (!existing) return null
  const db = getDb()
  db.prepare(
    'UPDATE faq_articles SET usage_count = usage_count + 1 WHERE id = ?',
  ).run(id)
  return getFaqById(id)
}

/** 轻量中英文分词：提取英文/数字词 + 中文 2-gram，用于 FAQ 相关度打分 */
function extractTokens(raw: string): Array<string> {
  const lower = raw.trim().toLowerCase()
  if (!lower) return []
  const tokens = new Set<string>()

  // 英文/数字词（>= 2 字符）
  const latinMatches = lower.match(/[a-z0-9]{2,}/g) ?? []
  for (const w of latinMatches) tokens.add(w)

  // 连续中文段：整段 + 2-gram
  const cjkRuns = lower.match(/[\u4e00-\u9fff]{2,}/g) ?? []
  for (const run of cjkRuns) {
    if (run.length <= 6) tokens.add(run)
    for (let i = 0; i <= run.length - 2; i++) {
      tokens.add(run.slice(i, i + 2))
    }
  }

  return Array.from(tokens)
}

/**
 * 对外免登录 FAQ 推荐：严格仅返回 published = 1 的公开 FAQ，最多前 3 条。
 * 输入少于 2 个字符返回空数组。
 */
export function suggestPublicFaqs(
  query: string,
  queueId?: string | null,
): Array<FaqArticle> {
  const trimmed = query.trim()
  if (trimmed.length < 2) return []

  const lowerQuery = trimmed.toLowerCase()
  const tokens = extractTokens(trimmed)
  if (tokens.length === 0) return []

  const candidates = listFaqs({ publishedOnly: true })
  const scored: Array<{ item: FaqArticle; score: number }> = []

  for (const faq of candidates) {
    const titleLower = faq.title.toLowerCase()
    const kwLower = faq.keywords.toLowerCase()
    const contentLower = faq.content.toLowerCase()
    const kwList = kwLower
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)

    let score = 0
    if (titleLower.includes(lowerQuery)) score += 12
    if (kwList.some((k) => k === lowerQuery || lowerQuery.includes(k))) {
      score += 10
    }

    for (const tok of tokens) {
      if (titleLower.includes(tok)) score += 6
      if (kwLower.includes(tok)) score += 4
      if (contentLower.includes(tok)) score += 1
    }

    if (score > 0 && queueId && faq.queueId === queueId) {
      score += 2
    }

    if (score > 0) {
      scored.push({ item: faq, score })
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return b.item.helpfulCount - a.item.helpfulCount
  })

  return scored.slice(0, 3).map((s) => s.item)
}
