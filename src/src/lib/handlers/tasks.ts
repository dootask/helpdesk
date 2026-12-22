import {
  badRequest,
  notFound,
  readJson,
  requireAgent,
  tokenFrom,
} from '#/lib/auth'
import {
  getDooTaskTaskOne,
  listDooTaskProjects,
  listDooTaskTasks,
  resolveUsers,
} from '#/lib/dootask-server'
import {
  linkTicketTask,
  listTicketTaskLinks,
  unlinkTicketTask,
} from '#/lib/repo/task-links'
import { addTicketComment, getTicketById } from '#/lib/repo/tickets'
import type { EnrichedTicketTaskLink, TicketTaskLink } from '#/lib/types'

async function enrichLink(
  link: TicketTaskLink,
  token: string | null,
): Promise<EnrichedTicketTaskLink> {
  const live = await getDooTaskTaskOne(token, link.taskId)
  if (!live) {
    return {
      ...link,
      accessible: false,
      completed: false,
      completeAt: null,
      flowItemName: '',
      columnName: '',
      assignees: [],
      updatedAt: null,
    }
  }
  return {
    ...link,
    taskTitle: live.name || link.taskTitle,
    projectId: live.projectId ?? link.projectId,
    projectName: live.projectName || link.projectName,
    accessible: true,
    completed: live.completed,
    completeAt: live.completeAt,
    flowItemName: live.flowItemName,
    columnName: live.columnName,
    assignees: live.assignees,
    updatedAt: live.updatedAt,
  }
}

export async function handleListDooTaskProjects(
  request: Request,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user
  try {
    const projects = await listDooTaskProjects(tokenFrom(request))
    return Response.json({ projects })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}

export async function handleListDooTaskTasks(
  request: Request,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const url = new URL(request.url)
  const rawPid = url.searchParams.get('project_id')
  const projectId = rawPid ? Number.parseInt(rawPid, 10) : undefined
  const keyword = url.searchParams.get('keyword') || undefined

  try {
    const tasks = await listDooTaskTasks(tokenFrom(request), {
      projectId: projectId && projectId > 0 ? projectId : undefined,
      keyword,
    })
    return Response.json({ tasks })
  } catch (e) {
    return badRequest((e as Error).message)
  }
}

export async function handleGetTicketTasks(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const ticket = getTicketById(id)
  if (!ticket) return notFound('工单不存在')

  const links = listTicketTaskLinks(ticket.id)
  const token = tokenFrom(request)
  const tasks = await Promise.all(links.map((l) => enrichLink(l, token)))
  return Response.json({ tasks })
}

export async function handleLinkTicketTask(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const ticket = getTicketById(id)
  if (!ticket) return notFound('工单不存在')

  const body = await readJson<{ taskId?: number }>(request)
  const taskId = Number(body?.taskId)
  if (!Number.isInteger(taskId) || taskId <= 0) {
    return badRequest('请输入有效的 DooTask 任务 ID')
  }

  const token = tokenFrom(request)
  const live = await getDooTaskTaskOne(token, taskId)
  if (!live) {
    return notFound('未找到该 DooTask 任务或当前账号无访问权限')
  }

  const { link, created } = linkTicketTask({
    ticketId: ticket.id,
    taskId: live.id,
    taskTitle: live.name,
    projectId: live.projectId,
    projectName: live.projectName,
    linkedBy: user.userid,
  })

  if (created) {
    addTicketComment({
      ticketId: ticket.id,
      visibility: 'internal',
      authorType: 'agent',
      authorId: user.userid,
      authorName: user.nickname,
      authorAvatar: user.avatar || '',
      content: `关联了 DooTask 研发任务 #${live.id} ${live.name}`,
    })
  }

  const enriched: EnrichedTicketTaskLink = {
    ...link,
    accessible: true,
    completed: live.completed,
    completeAt: live.completeAt,
    flowItemName: live.flowItemName,
    columnName: live.columnName,
    assignees: live.assignees,
    updatedAt: live.updatedAt,
  }

  return Response.json(
    { task: enriched, alreadyLinked: !created },
    { status: created ? 201 : 200 },
  )
}

export async function handleUnlinkTicketTask(
  request: Request,
  id: string,
  taskIdParam: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const ticket = getTicketById(id)
  if (!ticket) return notFound('工单不存在')

  const taskId = Number.parseInt(taskIdParam, 10)
  if (!Number.isInteger(taskId) || taskId <= 0) {
    return badRequest('无效的任务 ID')
  }

  const deleted = unlinkTicketTask(ticket.id, taskId)
  if (!deleted) return notFound('未找到该关联记录')
  return Response.json({ deleted: true })
}

export async function handleResolveUsers(request: Request): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const body = await readJson<{ userIds?: Array<number> }>(request)
  const ids = Array.isArray(body?.userIds)
    ? body.userIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : []
  const users = await resolveUsers(ids.slice(0, 50), tokenFrom(request))
  return Response.json({ users })
}
