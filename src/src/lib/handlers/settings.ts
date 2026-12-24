import { badRequest, notFound, readJson, requireAgent, tokenFrom } from '#/lib/auth'
import { buildOpenTicketCard, notifyUser } from '#/lib/dootask-server'
import {
  createCannedResponse,
  createQueue,
  deleteCannedResponse,
  deleteQueue,
  getBotConfig,
  getPortalSettings,
  listCannedResponses,
  listQueues,
  listSlaPolicies,
  recordKnownAdminAgentId,
  updateCannedResponse,
  updatePortalSettings,
  updateQueue,
  updateSlaPolicies,
} from '#/lib/repo/settings'
import { savePortalLogoFile } from '#/lib/uploads'
import type {
  PortalSettings,
  QueueAssignMode,
  SlaPolicy,
  TicketPriority,
} from '#/lib/types'

export async function handleGetSettings(request: Request): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  return Response.json({
    queues: listQueues(),
    slaPolicies: listSlaPolicies(),
    cannedResponses: listCannedResponses(),
    portalSettings: getPortalSettings(),
    botReady: Boolean(getBotConfig().token),
  })
}

export async function handleUpdateSlaPolicies(
  request: Request,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const body = await readJson<{ policies?: Array<SlaPolicy> }>(request)
  if (!body || !Array.isArray(body.policies) || body.policies.length === 0) {
    return badRequest('请提供有效的 SLA 策略配置')
  }

  const validPriorities = new Set<TicketPriority>([
    'urgent',
    'high',
    'normal',
    'low',
  ])
  const cleaned = body.policies.filter(
    (p) =>
      validPriorities.has(p.priority) &&
      Number.isFinite(Number(p.firstResponseMinutes)) &&
      Number.isFinite(Number(p.resolutionMinutes)),
  )
  if (cleaned.length === 0) {
    return badRequest('SLA 策略格式无效')
  }

  const slaPolicies = updateSlaPolicies(
    cleaned.map((p) => ({
      priority: p.priority,
      firstResponseMinutes: Number(p.firstResponseMinutes),
      resolutionMinutes: Number(p.resolutionMinutes),
    })),
  )
  return Response.json({ slaPolicies })
}

export async function handleUpdatePortalSettings(
  request: Request,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const body = await readJson<Partial<PortalSettings>>(request)
  if (!body) return badRequest('请求体格式错误')

  const portalSettings = updatePortalSettings(body)
  return Response.json({ portalSettings })
}

export async function handleUploadPortalLogo(
  request: Request,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return badRequest('请使用 multipart/form-data 上传图标')
  }

  const file = formData.get('file')
  if (!(file instanceof File)) {
    return badRequest('未找到上传文件字段 file')
  }

  try {
    const saved = await savePortalLogoFile(file)
    return Response.json({ logoUrl: saved.url, file: saved }, { status: 201 })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}

export async function handleCreateQueue(request: Request): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const body = await readJson<{
    name?: string
    description?: string
    color?: string
    assignMode?: QueueAssignMode
    agentUserIds?: Array<number>
  }>(request)
  if (!body?.name?.trim()) return badRequest('队列名称不能为空')

  const queue = createQueue({
    name: body.name,
    description: body.description,
    color: body.color,
    assignMode: body.assignMode,
    agentUserIds: body.agentUserIds,
  })
  return Response.json({ queue, queues: listQueues() }, { status: 201 })
}

export async function handleUpdateQueue(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const body = await readJson<{
    name?: string
    description?: string
    color?: string
    assignMode?: QueueAssignMode
    agentUserIds?: Array<number>
  }>(request)
  if (!body) return badRequest('请求体格式错误')

  const queue = updateQueue(id, body)
  if (!queue) return notFound('队列不存在')
  return Response.json({ queue, queues: listQueues() })
}

export async function handleDeleteQueue(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  try {
    const ok = deleteQueue(id)
    if (!ok) return notFound('队列不存在')
    return Response.json({ deleted: true, queues: listQueues() })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}

export async function handleCreateCanned(request: Request): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const body = await readJson<{
    title?: string
    content?: string
    category?: string
  }>(request)
  if (!body?.title?.trim() || !body?.content?.trim()) {
    return badRequest('标题与回复内容不能为空')
  }

  const item = createCannedResponse({
    title: body.title,
    content: body.content,
    category: body.category,
  })
  return Response.json(
    { item, cannedResponses: listCannedResponses() },
    { status: 201 },
  )
}

export async function handleUpdateCanned(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const body = await readJson<{
    title?: string
    content?: string
    category?: string
  }>(request)
  if (!body) return badRequest('请求体格式错误')

  const item = updateCannedResponse(id, body)
  if (!item) return notFound('快捷回复不存在')
  return Response.json({ item, cannedResponses: listCannedResponses() })
}

export async function handleDeleteCanned(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const ok = deleteCannedResponse(id)
  if (!ok) return notFound('快捷回复不存在')
  return Response.json({
    deleted: true,
    cannedResponses: listCannedResponses(),
  })
}

export async function handleTestBotNotify(request: Request): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  recordKnownAdminAgentId(user.userid)
  const token = tokenFrom(request)
  const md = [
    `**【工单中心】机器人通知测试**`,
    `- **触发人**：${user.nickname}`,
    `- **状态**：机器人通知通道运行正常，新工单与 SLA 告警将实时推送至此对话。`,
    '',
    buildOpenTicketCard(null, '打开工单中心'),
  ].join('\n')

  const ok = await notifyUser(user.userid, md, token)
  return Response.json({ sent: ok, botReady: Boolean(getBotConfig().token) })
}
