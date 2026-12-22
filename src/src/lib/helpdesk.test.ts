import { beforeEach, describe, expect, it } from 'vitest'
import { resetDbForTesting } from '#/lib/db'
import {
  buildOpenTicketCard,
  setNotifySenderForTesting,
  setTokenVerifierForTesting,
} from '#/lib/dootask-server'
import {
  handleGetPublicTicket,
  handlePortalCreateTicket,
  handlePublicCsat,
  handlePublicReply,
  handlePublicUpload,
} from '#/lib/handlers/portal'
import { handleTestBotNotify } from '#/lib/handlers/settings'
import {
  handleAddComment,
  handleGetAnalytics,
  handleGetMe,
  handleGetTicket,
  handleListTickets,
  handleUpdateTicket,
} from '#/lib/handlers/tickets'
import { runSlaScan } from '#/lib/notifications'
import { getKnownAdminAgentIds } from '#/lib/repo/settings'
import { createTicket } from '#/lib/repo/tickets'
import {
  canTransitionStatus,
  computeSlaDeadlines,
  DEFAULT_SLA_POLICIES,
  evaluateTicketSla,
} from '#/lib/sla'

describe('SLA engine & status state machine', () => {
  it('computes ok, warning (<=20% remaining), breached, and met states accurately', () => {
    const base = new Date('2026-01-01T00:00:00.000Z')
    const createdAt = base.toISOString()
    const { firstResponseDueAt, resolutionDueAt } = computeSlaDeadlines(
      createdAt,
      DEFAULT_SLA_POLICIES.high, // 60m FR / 480m Res
    )

    // 10m elapsed -> 50m left (83%) => ok
    const okRes = evaluateTicketSla(
      {
        status: 'open',
        createdAt,
        firstResponseDueAt,
        firstRespondedAt: null,
        resolutionDueAt,
        resolvedAt: null,
      },
      base.getTime() + 10 * 60_000,
    )
    expect(okRes.firstResponse).toBe('ok')
    expect(okRes.overall).toBe('ok')

    // 50m elapsed -> 10m left (16.7% <= 20%) => warning
    const warnRes = evaluateTicketSla(
      {
        status: 'open',
        createdAt,
        firstResponseDueAt,
        firstRespondedAt: null,
        resolutionDueAt,
        resolvedAt: null,
      },
      base.getTime() + 50 * 60_000,
    )
    expect(warnRes.firstResponse).toBe('warning')
    expect(warnRes.overall).toBe('warning')

    // 65m elapsed -> breached
    const breachRes = evaluateTicketSla(
      {
        status: 'open',
        createdAt,
        firstResponseDueAt,
        firstRespondedAt: null,
        resolutionDueAt,
        resolvedAt: null,
      },
      base.getTime() + 65 * 60_000,
    )
    expect(breachRes.firstResponse).toBe('breached')
    expect(breachRes.overall).toBe('breached')

    // Responded at 30m, resolved at 200m => met
    const metRes = evaluateTicketSla(
      {
        status: 'resolved',
        createdAt,
        firstResponseDueAt,
        firstRespondedAt: new Date(base.getTime() + 30 * 60_000).toISOString(),
        resolutionDueAt,
        resolvedAt: new Date(base.getTime() + 200 * 60_000).toISOString(),
      },
      base.getTime() + 220 * 60_000,
    )
    expect(metRes.firstResponse).toBe('met')
    expect(metRes.resolution).toBe('met')
    expect(metRes.overall).toBe('met')
  })

  it('enforces valid status transitions', () => {
    expect(canTransitionStatus('open', 'in_progress')).toBe(true)
    expect(canTransitionStatus('resolved', 'closed')).toBe(true)
    expect(canTransitionStatus('closed', 'open')).toBe(true)
    expect(canTransitionStatus('closed', 'pending_customer')).toBe(false)
    expect(canTransitionStatus('resolved', 'pending_customer')).toBe(false)
  })
})

describe('Permissions, internal note isolation, portal & SLA scan', () => {
  beforeEach(() => {
    resetDbForTesting({ seed: true })
    process.env.HELPDESK_AGENT_USER_IDS = '10'
    setTokenVerifierForTesting(async (token) => {
      if (token === 'agent-token') {
        return {
          userid: 10,
          nickname: '坐席小王',
          email: 'agent@local',
          identity: ['user'],
        }
      }
      if (token === 'member-token') {
        return {
          userid: 20,
          nickname: '普通员工小李',
          email: 'member@local',
          identity: ['user'],
        }
      }
      return null
    })
  })

  it('isolates internal notes from public tracker and regular members', async () => {
    // Public tracker for seeded HD-1001 (demo-track-1001) has 1 public + 1 internal comment
    const pubRes = await handleGetPublicTicket('demo-track-1001')
    expect(pubRes.status).toBe(200)
    const pubJson = (await pubRes.json()) as {
      ticket: { comments: Array<{ visibility: string; content: string }> }
    }
    expect(pubJson.ticket.comments.length).toBe(1)
    expect(pubJson.ticket.comments[0].visibility).toBe('public')
    expect(pubJson.ticket.comments.some((c) => c.content.includes('内部备注'))).toBe(
      false,
    )

    // Agent can see both public and internal comments
    const agentReq = new Request('http://localhost/apps/helpdesk/api/tickets/tkt_demo_1001', {
      headers: { Authorization: 'Bearer agent-token' },
    })
    const agentRes = await handleGetTicket(agentReq, 'tkt_demo_1001')
    expect(agentRes.status).toBe(200)
    const agentJson = (await agentRes.json()) as {
      comments: Array<{ visibility: string }>
    }
    expect(agentJson.comments.length).toBe(2)
    expect(agentJson.comments.some((c) => c.visibility === 'internal')).toBe(true)

    // Regular member cannot view another user's ticket or analytics
    const memberDetailRes = await handleGetTicket(
      new Request('http://localhost/apps/helpdesk/api/tickets/tkt_demo_1001', {
        headers: { Authorization: 'Bearer member-token' },
      }),
      'tkt_demo_1001',
    )
    expect(memberDetailRes.status).toBe(403)

    const memberAnalyticsRes = await handleGetAnalytics(
      new Request('http://localhost/apps/helpdesk/api/analytics', {
        headers: { Authorization: 'Bearer member-token' },
      }),
    )
    expect(memberAnalyticsRes.status).toBe(403)

    // Regular member list only returns their own tickets (0 initially)
    const memberListRes = await handleListTickets(
      new Request('http://localhost/apps/helpdesk/api/tickets', {
        headers: { Authorization: 'Bearer member-token' },
      }),
    )
    const memberList = (await memberListRes.json()) as { total: number }
    expect(memberList.total).toBe(0)
  })

  it('supports portal submission, guest follow-up, agent resolve, and CSAT', async () => {
    const sentMessages: Array<{ userid: number; text: string }> = []
    setNotifySenderForTesting(async (userid, text) => {
      sentMessages.push({ userid, text })
      return true
    })

    // 1. Portal submit
    const createRes = await handlePortalCreateTicket(
      new Request('http://localhost/apps/helpdesk/api/portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '外部客户无法登录客户端',
          description: '输入正确密码后提示网络异常，已尝试切换 Wi-Fi 仍无法登录。',
          queueId: 'q_account',
          priority: 'high',
          requesterName: '赵客户',
          requesterEmail: 'zhao@client.example.com',
        }),
      }),
    )
    expect(createRes.status).toBe(201)
    const created = (await createRes.json()) as {
      ticketNo: string
      trackToken: string
    }
    expect(created.ticketNo).toMatch(/^HD-\d+$/)

    // 2. Agent adds internal note + public reply (completes first response SLA)
    const noteRes = await handleAddComment(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${created.ticketNo}/comments`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          content: '机密排查：检查客户出口防火墙白名单',
          visibility: 'internal',
        }),
      }),
      created.ticketNo,
    )
    expect(noteRes.status).toBe(201)

    const pubReplyRes = await handleAddComment(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${created.ticketNo}/comments`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          content: '您好，已协助排查并刷新了您的登录会话，请重试登录。',
          visibility: 'public',
        }),
      }),
      created.ticketNo,
    )
    expect(pubReplyRes.status).toBe(201)
    const pubReplyJson = (await pubReplyRes.json()) as {
      ticket: { firstRespondedAt: string | null; status: string }
    }
    expect(pubReplyJson.ticket.firstRespondedAt).not.toBeNull()
    expect(pubReplyJson.ticket.status).toBe('in_progress')

    // 3. Guest follow-up
    const guestReplyRes = await handlePublicReply(
      new Request(`http://localhost/apps/helpdesk/api/public/track/${created.trackToken}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '已经可以正常登录了，谢谢！' }),
      }),
      created.trackToken,
    )
    expect(guestReplyRes.status).toBe(201)
    const guestView = (await guestReplyRes.json()) as {
      ticket: { comments: Array<{ content: string }> }
    }
    expect(guestView.ticket.comments.length).toBe(2)
    expect(
      guestView.ticket.comments.some((c) => c.content.includes('机密排查')),
    ).toBe(false)

    // 4. Agent resolves ticket, guest submits 5-star CSAT
    const resolveRes = await handleUpdateTicket(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${created.ticketNo}`, {
        method: 'PATCH',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: 'resolved' }),
      }),
      created.ticketNo,
    )
    expect(resolveRes.status).toBe(200)

    const csatRes = await handlePublicCsat(
      new Request(`http://localhost/apps/helpdesk/api/public/track/${created.trackToken}/csat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: 5, comment: '处理很快！' }),
      }),
      created.trackToken,
    )
    expect(csatRes.status).toBe(200)
    const csatJson = (await csatRes.json()) as {
      ticket: { csatScore: number; csatComment: string }
    }
    expect(csatJson.ticket.csatScore).toBe(5)
    expect(csatJson.ticket.csatComment).toBe('处理很快！')
  })

  it('deduplicates SLA scan bot alerts', async () => {
    resetDbForTesting({ seed: false })
    const sent: Array<string> = []
    setNotifySenderForTesting(async (_uid, text) => {
      sent.push(text)
      return true
    })

    const tk = createTicket({
      title: '紧急 SLA 扫描测试单',
      description: '测试预警与超时去重',
      priority: 'urgent', // 30m FR / 240m Res
      queueId: 'q_tech',
      source: 'internal',
      requesterType: 'internal',
      requesterId: 20,
      requesterName: '员工A',
      assigneeId: 10,
      assigneeName: '坐席小王',
    })

    const createdMs = new Date(tk.createdAt).getTime()
    // 25m elapsed -> FR warning (5m left <= 6m)
    const r1 = await runSlaScan(createdMs + 25 * 60_000)
    expect(r1.warnings).toBe(1)
    expect(sent.length).toBe(1)
    expect(sent[0]).toContain('**【SLA 告警】')
    expect(sent[0]).toContain('data-app-key="home"')

    // Run again at 26m -> deduplicated, 0 new warnings
    const r2 = await runSlaScan(createdMs + 26 * 60_000)
    expect(r2.warnings).toBe(0)
    expect(sent.length).toBe(1)

    // 35m elapsed -> FR breached
    const r3 = await runSlaScan(createdMs + 35 * 60_000)
    expect(r3.breaches).toBe(1)
    expect(sent.length).toBe(2)

    // Run again at 36m -> deduplicated
    const r4 = await runSlaScan(createdMs + 36 * 60_000)
    expect(r4.breaches).toBe(0)
    expect(sent.length).toBe(2)
  })

  it('rejects dangerous upload file extensions on public portal', async () => {
    const fd = new FormData()
    fd.append(
      'file',
      new File(['<script>alert(1)</script>'], 'evil.html', {
        type: 'text/html',
      }),
    )
    const res = await handlePublicUpload(
      new Request('http://localhost/apps/helpdesk/api/portal/upload', {
        method: 'POST',
        body: fd,
      }),
    )
    expect(res.status).toBe(400)
    const data = (await res.json()) as { error: string }
    expect(data.error).toContain('.html')
  })

  it('omits empty ticketId in test bot alert card and notifies default admin fallback when HELPDESK_AGENT_USER_IDS is empty', async () => {
    resetDbForTesting({ seed: false })
    process.env.HELPDESK_AGENT_USER_IDS = ''
    setTokenVerifierForTesting(async (token) => {
      if (token === 'sysadmin-token') {
        return {
          userid: 99,
          nickname: '系统管理员',
          email: 'sysadmin@local',
          identity: ['admin'],
        }
      }
      return null
    })

    const sent: Array<{ userid: number; text: string }> = []
    setNotifySenderForTesting(async (userid, text) => {
      sent.push({ userid, text })
      return true
    })

    // 1. Admin visits workbench (/api/me) -> recorded into sys_settings.known_admin_agent_ids
    const meRes = await handleGetMe(
      new Request('http://localhost/apps/helpdesk/api/me', {
        headers: { Authorization: 'Bearer sysadmin-token' },
      }),
    )
    expect(meRes.status).toBe(200)
    expect(getKnownAdminAgentIds()).toEqual([99])

    // 2. Test bot notify uses {"tab":"tickets"} and never empty ticketId
    const testRes = await handleTestBotNotify(
      new Request('http://localhost/apps/helpdesk/api/settings/test-notify', {
        method: 'POST',
        headers: { Authorization: 'Bearer sysadmin-token' },
      }),
    )
    expect(testRes.status).toBe(200)
    expect(sent.length).toBe(1)
    expect(sent[0].text).not.toContain('"ticketId":""')
    expect(sent[0].text).toContain('{"tab":"tickets"}')
    expect(buildOpenTicketCard('tkt_123', '查看')).toContain('{"ticketId":"tkt_123"}')

    // 3. Unauthenticated external portal submission notifies recorded default admin (userid=99)
    const portalRes = await handlePortalCreateTicket(
      new Request('http://localhost/apps/helpdesk/api/portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '外部访客门户新工单通知兜底测试',
          description: '验证 HELPDESK_AGENT_USER_IDS 留空时默认管理员可收到机器人通知。',
          queueId: 'q_tech',
          priority: 'normal',
          requesterName: '外部访客',
          requesterEmail: 'guest@example.com',
        }),
      }),
    )
    expect(portalRes.status).toBe(201)
    // Wait a microtask tick for fire-and-forget notifyNewTicket
    await new Promise((r) => setTimeout(r, 20))
    const newTicketAlert = sent.find((m) => m.text.includes('**【新工单】'))
    expect(newTicketAlert).toBeDefined()
    expect(newTicketAlert?.userid).toBe(99)
  })
})
