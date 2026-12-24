import { badRequest, notFound, readJson, requireAgent } from '#/lib/auth'
import {
  createFaq,
  deleteFaq,
  incrementFaqHelpful,
  incrementFaqUsage,
  listFaqs,
  suggestPublicFaqs,
  updateFaq,
} from '#/lib/repo/faqs'

export async function handleListFaqs(request: Request): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user
  return Response.json({ faqs: listFaqs() })
}

export async function handleCreateFaq(request: Request): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const body = await readJson<{
    title?: string
    content?: string
    keywords?: string
    queueId?: string | null
    published?: boolean
  }>(request)
  if (!body?.title?.trim() || !body?.content?.trim()) {
    return badRequest('FAQ 标题与解决方案正文不能为空')
  }

  const faq = createFaq({
    title: body.title,
    content: body.content,
    keywords: body.keywords,
    queueId: body.queueId ?? null,
    published: body.published !== false,
    updatedBy: user.userid,
  })
  return Response.json({ faq, faqs: listFaqs() }, { status: 201 })
}

export async function handleUpdateFaq(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const body = await readJson<{
    title?: string
    content?: string
    keywords?: string
    queueId?: string | null
    published?: boolean
  }>(request)
  if (!body) return badRequest('请求体格式错误')

  const faq = updateFaq(id, { ...body, updatedBy: user.userid })
  if (!faq) return notFound('FAQ 不存在')
  return Response.json({ faq, faqs: listFaqs() })
}

export async function handleDeleteFaq(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const ok = deleteFaq(id)
  if (!ok) return notFound('FAQ 不存在')
  return Response.json({ deleted: true, faqs: listFaqs() })
}

export async function handleUseFaq(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireAgent(request)
  if (user instanceof Response) return user

  const faq = incrementFaqUsage(id)
  if (!faq) return notFound('FAQ 不存在')
  return Response.json({ faq })
}

/** 外部免登录推荐：仅返回 published=1 的公开 FAQ */
export async function handlePortalFaqSuggest(
  request: Request,
): Promise<Response> {
  const url = new URL(request.url)
  const q = url.searchParams.get('q') || ''
  const queueId = url.searchParams.get('queueId') || null
  const items = suggestPublicFaqs(q, queueId).map((f) => ({
    id: f.id,
    title: f.title,
    content: f.content,
    queueId: f.queueId,
    helpfulCount: f.helpfulCount,
  }))
  return Response.json({ items })
}

/** 外部免登录点击「已解决，无需提单」累计拦截数 */
export async function handlePortalFaqHelpful(id: string): Promise<Response> {
  const faq = incrementFaqHelpful(id)
  if (!faq) return notFound('FAQ 不存在或未公开')
  return Response.json({
    ok: true,
    helpfulCount: faq.helpfulCount,
  })
}
