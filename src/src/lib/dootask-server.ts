import { getBotConfig, setBotConfig } from '#/lib/repo/settings'
import type {
  DooTaskProjectLite,
  DooTaskTaskLite,
  UserLite,
} from '#/lib/types'

const TOKEN_TTL_MS = 60_000
const DEFAULT_BOT_NAME = '工单中心'

function serverUrl(): string {
  return (process.env.DOOTASK_SERVER || 'http://nginx').replace(/\/+$/, '')
}

function appId(): string {
  return process.env.DOOTASK_APP_ID || 'helpdesk'
}

export function normalizeAvatar(raw?: string): string | undefined {
  if (!raw) return undefined
  let s = raw.trim()
  if (!s) return undefined
  s = s.replace(/^\{\{RemoteURL\}\}\/?/, '/')
  const origin = serverUrl().replace(/\/+$/, '')
  if (origin && s.startsWith(origin)) s = s.slice(origin.length)
  s = s.replace(/^https?:\/\/(nginx|localhost|127\.0\.0\.1)(:\d+)?/i, '')
  return s || undefined
}

type DTClient = {
  get: <T = unknown>(api: string, params?: unknown) => Promise<T>
  post: <T = unknown>(api: string, body?: unknown) => Promise<T>
  sendBotMessage: <T = unknown>(message: {
    userid: number
    text: string
    bot_type?: string
    bot_name?: string
    silence?: boolean
  }) => Promise<T>
  setAppBadge: (
    userid: number,
    options: { count?: number; dot?: boolean; menuKey?: string },
  ) => Promise<unknown>
  getUserBasic: (userid: number) => Promise<{
    userid: number
    nickname?: string
    email?: string
    userimg?: string
  }>
  getUserInfo: (noCache?: boolean) => Promise<{
    userid: number
    identity?: Array<string>
    nickname?: string
    email?: string
    userimg?: string
  }>
}

async function makeClient(
  token: string,
  extra?: { appid?: string; secret?: string },
): Promise<DTClient | null> {
  try {
    const mod = await import('@dootask/tools')
    const Ctor = (
      mod as unknown as { DooTaskClient: new (o: unknown) => DTClient }
    ).DooTaskClient
    return new Ctor({
      token,
      server: serverUrl(),
      timeoutMs: 8000,
      ...(extra ?? {}),
    })
  } catch {
    return null
  }
}

export interface VerifiedUser {
  userid: number
  nickname: string
  email?: string
  avatar?: string
  identity: Array<string>
}

interface TaskClientMock {
  listProjects?: (token: string | null) => Promise<Array<DooTaskProjectLite>>
  listTasks?: (
    token: string | null,
    params: { projectId?: number; keyword?: string },
  ) => Promise<Array<DooTaskTaskLite>>
  getTaskOne?: (
    token: string | null,
    taskId: number,
  ) => Promise<DooTaskTaskLite | null>
}

interface ServerState {
  tokenCache: Map<string, { value: VerifiedUser; expiresAt: number }>
  userCache: Map<number, UserLite>
  customTokenVerifier: ((token: string) => Promise<VerifiedUser | null>) | null
  customNotifySender:
    | ((userid: number, text: string, operatorToken: string | null) => Promise<boolean>)
    | null
  customTaskClient: TaskClientMock | null
}

const SERVER_STATE_KEY = Symbol.for('helpdesk.server-state')

function serverState(): ServerState {
  const g = globalThis as unknown as Record<symbol, ServerState | undefined>
  return (g[SERVER_STATE_KEY] ??= {
    tokenCache: new Map(),
    userCache: new Map(),
    customTokenVerifier: null,
    customNotifySender: null,
    customTaskClient: null,
  })
}

export function setTaskClientForTesting(mock: TaskClientMock | null): void {
  serverState().customTaskClient = mock
}

export function setTokenVerifierForTesting(
  fn: ((token: string) => Promise<VerifiedUser | null>) | null,
): void {
  const s = serverState()
  s.customTokenVerifier = fn
  s.tokenCache.clear()
}

export function setNotifySenderForTesting(
  fn:
    | ((userid: number, text: string, operatorToken: string | null) => Promise<boolean>)
    | null,
): void {
  serverState().customNotifySender = fn
}

export async function verifyUserToken(
  token: string | null,
): Promise<VerifiedUser | null> {
  if (!token) return null
  const s = serverState()
  if (s.customTokenVerifier) {
    return s.customTokenVerifier(token)
  }

  const now = Date.now()
  const hit = s.tokenCache.get(token)
  if (hit && hit.expiresAt > now) {
    return hit.value
  }

  try {
    const client = await makeClient(token)
    if (!client) return null
    const info = await client.getUserInfo(true)
    const userid = Number(info.userid)
    if (!Number.isFinite(userid) || userid <= 0) return null

    const value: VerifiedUser = {
      userid,
      nickname: info.nickname?.trim() || `用户#${userid}`,
      email: info.email || undefined,
      avatar: normalizeAvatar(info.userimg),
      identity: Array.isArray(info.identity) ? info.identity : [],
    }
    s.tokenCache.set(token, { value, expiresAt: now + TOKEN_TTL_MS })
    s.userCache.set(userid, {
      userid,
      nickname: value.nickname,
      email: value.email,
      avatar: value.avatar,
    })
    return value
  } catch {
    return null
  }
}

export async function resolveUsers(
  userIds: Array<number>,
  operatorToken?: string | null,
): Promise<Record<number, UserLite>> {
  const s = serverState()
  const result: Record<number, UserLite> = {}
  const missing: Array<number> = []

  for (const rawId of userIds) {
    const id = Number(rawId)
    if (!Number.isInteger(id) || id <= 0) continue
    const cached = s.userCache.get(id)
    if (cached) result[id] = cached
    else if (!missing.includes(id)) missing.push(id)
  }

  const effectiveToken = operatorToken || getBotConfig().token
  if (missing.length > 0 && effectiveToken) {
    const client = await makeClient(effectiveToken)
    if (client) {
      await Promise.all(
        missing.map(async (id) => {
          try {
            const u = await client.getUserBasic(id)
            const lite: UserLite = {
              userid: id,
              nickname: u.nickname?.trim() || `用户#${id}`,
              email: u.email,
              avatar: normalizeAvatar(u.userimg),
            }
            s.userCache.set(id, lite)
            result[id] = lite
          } catch {
            result[id] = { userid: id, nickname: `用户#${id}` }
          }
        }),
      )
    }
  }

  for (const id of missing) {
    if (!(id in result)) {
      result[id] = { userid: id, nickname: `用户#${id}` }
    }
  }
  return result
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function fetchBotToken(
  client: DTClient,
  botUserId: number,
): Promise<string | null> {
  try {
    const dlg = await client.post<{ id?: number }>('/api/dialog/open/user', {
      userid: botUserId,
    })
    const dialogId = Number(dlg.id) || null
    if (!dialogId) return null

    await client.post('/api/dialog/msg/sendtext', {
      dialog_id: dialogId,
      text: '/token',
    })

    for (let i = 0; i < 6; i++) {
      await delay(1500)
      const res = await client.get<{
        list?: Array<{
          type?: string
          msg?: { type?: string; data?: { token?: string } }
        }>
      }>('/api/dialog/msg/list', { dialog_id: dialogId, take: 10 })
      const list = Array.isArray(res.list) ? res.list : []
      for (const m of list) {
        if (
          m.type === 'template' &&
          m.msg?.type === '/token' &&
          m.msg.data?.token
        ) {
          return String(m.msg.data.token)
        }
      }
    }
    return null
  } catch (e) {
    console.error('[helpdesk] fetchBotToken failed:', (e as Error).message)
    return null
  }
}

let ensureBotInFlight: Promise<{ userid: number | null; token: string } | null> | null =
  null

/**
 * 查找或创建「工单中心」机器人并持久化 bot_token 到 sys_settings。
 */
export async function ensureBot(
  operatorToken: string | null,
): Promise<{ userid: number | null; token: string } | null> {
  const cached = getBotConfig()
  if (cached.token) {
    return { userid: cached.userid, token: cached.token }
  }
  if (!operatorToken) return null

  if (ensureBotInFlight) return ensureBotInFlight

  ensureBotInFlight = (async () => {
    try {
      const client = await makeClient(operatorToken)
      if (!client) return null
      const name = cached.name || DEFAULT_BOT_NAME

      let botId: number | null = null
      try {
        const list = await client.get<{
          list?: Array<{ id?: number; name?: string }>
        }>('/api/users/bot/list')
        const found = (list.list ?? []).find((b) => b.name === name)
        if (found) botId = Number(found.id) || null
      } catch {
        // fallback to create
      }

      if (!botId) {
        const created = await client.post<{ id?: number }>(
          '/api/users/bot/edit',
          { name },
        )
        botId = Number(created.id) || null
      }
      if (!botId) return null

      const token = await fetchBotToken(client, botId)
      if (!token) return null

      setBotConfig({ userid: botId, token, name })
      return { userid: botId, token }
    } catch (e) {
      console.error('[helpdesk] ensureBot failed:', (e as Error).message)
      return null
    } finally {
      ensureBotInFlight = null
    }
  })()

  return ensureBotInFlight
}

export async function notifyUser(
  userid: number,
  text: string,
  operatorToken: string | null = null,
): Promise<boolean> {
  if (!userid || userid <= 0 || !text) return false
  const s = serverState()
  if (s.customNotifySender) {
    return s.customNotifySender(userid, text, operatorToken)
  }

  try {
    const bot = await ensureBot(operatorToken)
    if (bot?.token) {
      const client = await makeClient(bot.token)
      if (client) {
        const dlg = await client.post<{ id?: number }>(
          '/api/dialog/open/user',
          { userid },
        )
        const dialogId = Number(dlg.id) || null
        if (dialogId) {
          await client.post('/api/dialog/msg/sendtext', {
            dialog_id: dialogId,
            text,
            text_type: 'md',
          })
          return true
        }
      }
    }

    if (operatorToken) {
      const client = await makeClient(operatorToken)
      if (client) {
        await client.sendBotMessage({
          userid,
          text,
          bot_name: DEFAULT_BOT_NAME,
        })
        return true
      }
    }

    return false
  } catch (e) {
    console.error('[helpdesk] notifyUser failed:', (e as Error).message)
    return false
  }
}

export async function syncUserBadge(userid: number, count: number): Promise<void> {
  const secret = process.env.APP_SECRET?.trim()
  if (!secret || !userid || userid <= 0) return
  try {
    const client = await makeClient('', { appid: appId(), secret })
    if (!client) return
    if (count > 0) {
      await client.setAppBadge(userid, { count, menuKey: 'home' })
    } else {
      await client.setAppBadge(userid, { count: 0, dot: false, menuKey: 'home' })
    }
  } catch (e) {
    console.error('[helpdesk] syncUserBadge failed:', (e as Error).message)
  }
}

/** 构造 DooTask 聊天卡片内的 open-micro-app 按钮（复用主入口 home） */
export function buildOpenTicketCard(
  ticketId: string | null | undefined,
  label: string,
): string {
  const id = appId()
  const cleanId = ticketId?.trim() ?? ''
  const query = cleanId ? { ticketId: cleanId } : { tab: 'tickets' }
  const encoded = JSON.stringify(query)
  return `> <div class="open-micro-app" data-app-id="${id}" data-app-key="home" data-app-query='${encoded}'>${label}</div>`
}

// ---- DooTask Projects & Tasks (all paths with /api/ prefix) ----

interface RawTaskObj {
  id?: number
  name?: string
  project_id?: number
  project_name?: string
  column_name?: string
  complete_at?: string | null
  flow_item_name?: string
  updated_at?: string | null
  task_user?: Array<{
    userid?: number
    owner?: number
    nickname?: string
    userimg?: string
  }>
}

async function normalizeTaskObj(
  raw: RawTaskObj,
  token: string | null,
): Promise<DooTaskTaskLite | null> {
  const id = Number(raw?.id)
  if (!Number.isFinite(id) || id <= 0) return null

  const rawUsers = Array.isArray(raw.task_user) ? raw.task_user : []
  const owners = rawUsers.filter((u) => Number(u.owner) === 1)
  const pickedUsers = owners.length > 0 ? owners : rawUsers
  const missingIds = pickedUsers
    .filter((u) => Number(u.userid) > 0 && !u.nickname)
    .map((u) => Number(u.userid))
  const resolved =
    missingIds.length > 0 ? await resolveUsers(missingIds, token) : {}

  const assignees: Array<UserLite> = pickedUsers
    .filter((u) => Number(u.userid) > 0)
    .map((u) => {
      const uid = Number(u.userid)
      return {
        userid: uid,
        nickname:
          u.nickname?.trim() || resolved[uid]?.nickname || `用户#${uid}`,
        avatar: normalizeAvatar(u.userimg) ?? resolved[uid]?.avatar,
      }
    })

  const completeAt =
    typeof raw.complete_at === 'string' && raw.complete_at.trim()
      ? raw.complete_at
      : null

  return {
    id,
    name: String(raw.name || `任务 #${id}`),
    projectId: Number(raw.project_id) > 0 ? Number(raw.project_id) : null,
    projectName: raw.project_name ? String(raw.project_name) : '',
    columnName: raw.column_name ? String(raw.column_name) : '',
    completed: Boolean(completeAt),
    completeAt,
    flowItemName: raw.flow_item_name ? String(raw.flow_item_name) : '',
    assignees,
    updatedAt: raw.updated_at ? String(raw.updated_at) : null,
  }
}

export async function listDooTaskProjects(
  token: string | null,
): Promise<Array<DooTaskProjectLite>> {
  const mock = serverState().customTaskClient
  if (mock?.listProjects) return mock.listProjects(token)

  if (!token) {
    if (process.env.NODE_ENV !== 'production') {
      return [
        { id: 101, name: '核心产品研发（演示项目）', desc: '本地演示项目' },
        { id: 102, name: '客户定制与运维（演示项目）', desc: '本地演示项目' },
      ]
    }
    return []
  }

  const client = await makeClient(token)
  if (!client) return []

  const res = await client.get<{
    data?: Array<{ id?: number; name?: string; desc?: string }>
    list?: Array<{ id?: number; name?: string; desc?: string }>
  }>('/api/project/lists', {
    archived: 'no',
    getstatistics: 'no',
    pagesize: 100,
  })

  const rawList = Array.isArray(res?.data)
    ? res.data
    : Array.isArray(res?.list)
      ? res.list
      : Array.isArray(res)
        ? (res as Array<{ id?: number; name?: string; desc?: string }>)
        : []

  return rawList
    .filter((p) => Number(p.id) > 0 && p.name)
    .map((p) => ({
      id: Number(p.id),
      name: String(p.name),
      desc: p.desc ? String(p.desc) : undefined,
    }))
}

export async function listDooTaskTasks(
  token: string | null,
  params: { projectId?: number; keyword?: string },
): Promise<Array<DooTaskTaskLite>> {
  const mock = serverState().customTaskClient
  if (mock?.listTasks) return mock.listTasks(token, params)

  if (!token) {
    if (process.env.NODE_ENV !== 'production') {
      const demo: Array<DooTaskTaskLite> = [
        {
          id: 5001,
          name: '修复企业微信全量同步 504 超时问题',
          projectId: 101,
          projectName: '核心产品研发（演示项目）',
          columnName: '进行中',
          completed: false,
          completeAt: null,
          flowItemName: '研发中',
          assignees: [{ userid: 1, nickname: '演示坐席' }],
          updatedAt: new Date().toISOString(),
        },
        {
          id: 5002,
          name: '补齐报表 PDF 导出中文字体包',
          projectId: 101,
          projectName: '核心产品研发（演示项目）',
          columnName: '已完成',
          completed: true,
          completeAt: new Date().toISOString(),
          flowItemName: '已发布',
          assignees: [{ userid: 1, nickname: '演示坐席' }],
          updatedAt: new Date().toISOString(),
        },
      ]
      return demo.filter((item) => {
        if (params.projectId && item.projectId !== params.projectId) return false
        if (
          params.keyword?.trim() &&
          !item.name.toLowerCase().includes(params.keyword.trim().toLowerCase())
        ) {
          return false
        }
        return true
      })
    }
    return []
  }

  const client = await makeClient(token)
  if (!client) return []

  const query: Record<string, unknown> = {
    with_extend: 'project_name',
    archived: 'no',
    deleted: 'no',
    pagesize: 40,
  }
  if (params.projectId && params.projectId > 0) {
    query.project_id = params.projectId
  }
  if (params.keyword?.trim()) {
    query['keys[name]'] = params.keyword.trim()
  }

  const res = await client.get<{
    data?: Array<RawTaskObj>
    list?: Array<RawTaskObj>
  }>('/api/project/task/lists', query)

  const rawList = Array.isArray(res?.data)
    ? res.data
    : Array.isArray(res?.list)
      ? res.list
      : Array.isArray(res)
        ? (res as Array<RawTaskObj>)
        : []

  const normalized = await Promise.all(
    rawList.map((r) => normalizeTaskObj(r, token)),
  )
  return normalized.filter((t): t is DooTaskTaskLite => t !== null)
}

export async function getDooTaskTaskOne(
  token: string | null,
  taskId: number,
): Promise<DooTaskTaskLite | null> {
  if (!Number.isInteger(taskId) || taskId <= 0) return null
  const mock = serverState().customTaskClient
  if (mock?.getTaskOne) return mock.getTaskOne(token, taskId)

  if (!token) {
    if (process.env.NODE_ENV !== 'production') {
      return {
        id: taskId,
        name: `演示研发任务 #${taskId}`,
        projectId: 101,
        projectName: '核心产品研发（演示项目）',
        columnName: '进行中',
        completed: false,
        completeAt: null,
        flowItemName: '研发中',
        assignees: [{ userid: 1, nickname: '演示坐席' }],
        updatedAt: new Date().toISOString(),
      }
    }
    return null
  }

  try {
    const client = await makeClient(token)
    if (!client) return null
    const raw = await client.get<RawTaskObj>('/api/project/task/one', {
      task_id: taskId,
    })
    return normalizeTaskObj(raw, token)
  } catch {
    return null
  }
}
