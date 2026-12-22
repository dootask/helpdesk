import { verifyUserToken } from '#/lib/dootask-server'
import type { AuthUser } from '#/lib/types'

export function getConfiguredAgentIds(): Array<number> {
  return (process.env.HELPDESK_AGENT_USER_IDS || '')
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0)
}

export function resolveRoles(
  userid: number,
  identity: Array<string>,
  configuredAgents: Array<number>,
): { isAgent: boolean; isAdmin: boolean } {
  const isSysAdmin = identity.includes('admin')
  if (configuredAgents.length > 0) {
    const isAgent = configuredAgents.includes(userid)
    return { isAgent, isAdmin: isAgent || isSysAdmin }
  }
  return { isAgent: isSysAdmin, isAdmin: isSysAdmin }
}

/** 仅认 Authorization: Bearer <token>，不信任客户端自报头 */
export function tokenFrom(request: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')
  return m ? m[1] : null
}

export function unauthorized(error = '未提供有效的身份令牌'): Response {
  return Response.json({ error, code: 'UNAUTHORIZED' }, { status: 401 })
}

export function forbidden(error = '无权执行此操作'): Response {
  return Response.json({ error, code: 'FORBIDDEN' }, { status: 403 })
}

export function badRequest(
  error: string,
  code = 'BAD_REQUEST',
  details?: unknown,
): Response {
  const body: Record<string, unknown> = { error, code }
  if (details !== undefined) body.details = details
  return Response.json(body, { status: 400 })
}

export function notFound(error = '资源不存在', code = 'NOT_FOUND'): Response {
  return Response.json({ error, code }, { status: 404 })
}

export async function tryResolveUser(request: Request): Promise<AuthUser | null> {
  const token = tokenFrom(request)
  if (!token) return null
  const verified = await verifyUserToken(token)
  if (!verified) return null
  const configured = getConfiguredAgentIds()
  const { isAgent, isAdmin } = resolveRoles(
    verified.userid,
    verified.identity,
    configured,
  )
  return {
    userid: verified.userid,
    nickname: verified.nickname,
    email: verified.email,
    avatar: verified.avatar,
    isAgent,
    isAdmin,
  }
}

export async function requireUser(request: Request): Promise<AuthUser | Response> {
  const token = tokenFrom(request)
  const configured = getConfiguredAgentIds()

  if (token) {
    const verified = await verifyUserToken(token)
    if (!verified) {
      return unauthorized('身份令牌无效或已过期')
    }
    const { isAgent, isAdmin } = resolveRoles(
      verified.userid,
      verified.identity,
      configured,
    )
    return {
      userid: verified.userid,
      nickname: verified.nickname,
      email: verified.email,
      avatar: verified.avatar,
      isAgent,
      isAdmin,
    }
  }

  if (process.env.NODE_ENV !== 'production') {
    const fallbackId = configured[0] ?? 1
    return {
      userid: fallbackId,
      nickname: '演示坐席',
      email: 'agent@local',
      avatar: '',
      isAgent: true,
      isAdmin: true,
    }
  }

  return unauthorized('未提供有效的身份令牌')
}

export async function requireAgent(request: Request): Promise<AuthUser | Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user
  if (!user.isAgent) {
    return forbidden('仅坐席/管理员可执行此操作')
  }
  return user
}

export async function readJson<T = Record<string, unknown>>(
  request: Request,
): Promise<T | null> {
  try {
    return (await request.json()) as T
  } catch {
    return null
  }
}
