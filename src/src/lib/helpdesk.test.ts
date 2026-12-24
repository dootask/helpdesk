import { beforeEach, describe, expect, it } from 'vitest'
import { pickLeastLoaded, pickRoundRobin } from '#/lib/assignment'
import { resetDbForTesting } from '#/lib/db'
import {
  buildOpenTicketCard,
  setNotifySenderForTesting,
  setTaskClientForTesting,
  setTokenVerifierForTesting,
} from '#/lib/dootask-server'
import {
  buildEmbedSearch,
  buildPortalIframeCode,
  buildPortalIframeUrl,
  parseEmbedParams,
} from '#/lib/embed'
import {
  handleCreateFaq,
  handlePortalFaqHelpful,
  handlePortalFaqSuggest,
  handleUseFaq,
} from '#/lib/handlers/faqs'
import {
  handleGetPublicTicket,
  handlePortalCreateTicket,
  handlePublicCsat,
  handlePublicReply,
  handlePublicUpload,
} from '#/lib/handlers/portal'
import {
  handleTestBotNotify,
  handleUpdatePortalSettings,
  handleUploadPortalLogo,
} from '#/lib/handlers/settings'
import {
  handleGetTicketTasks,
  handleLinkTicketTask,
  handleUnlinkTicketTask,
} from '#/lib/handlers/tasks'
import {
  handleAddComment,
  handleGetAnalytics,
  handleGetMe,
  handleGetTicket,
  handleListTickets,
  handleMergeTicket,
  handleUpdateTicket,
} from '#/lib/handlers/tickets'
import { runSlaScan } from '#/lib/notifications'
import {
  getKnownAdminAgentIds,
  recordKnownAdminAgentId,
  updateQueue,
} from '#/lib/repo/settings'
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

describe('v0.2.0 Smart Auto-Assignment & DooTask Task Linking', () => {
  beforeEach(() => {
    resetDbForTesting({ seed: false })
    process.env.HELPDESK_AGENT_USER_IDS = '10,20,30'
    setTaskClientForTesting(null)
    setTokenVerifierForTesting(async (token) => {
      if (token === 'agent-token') {
        return {
          userid: 10,
          nickname: '坐席A',
          email: 'a@local',
          identity: ['user'],
        }
      }
      if (token === 'member-token') {
        return {
          userid: 50,
          nickname: '普通成员',
          email: 'm@local',
          identity: ['user'],
        }
      }
      return null
    })
  })

  it('rotates circularly in round_robin mode and writes internal system log without leaking publicly', async () => {
    expect(pickRoundRobin([30, 10, 20], null)).toBe(10)
    expect(pickRoundRobin([30, 10, 20], 10)).toBe(20)
    expect(pickRoundRobin([30, 10, 20], 20)).toBe(30)
    expect(pickRoundRobin([30, 10, 20], 30)).toBe(10)

    updateQueue('q_tech', {
      assignMode: 'round_robin',
      agentUserIds: [10, 20],
    })

    const sent: Array<{ userid: number; text: string }> = []
    setNotifySenderForTesting(async (userid, text) => {
      sent.push({ userid, text })
      return true
    })

    const submitPortal = async (idx: number) => {
      const res = await handlePortalCreateTicket(
        new Request('http://localhost/apps/helpdesk/api/portal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: `轮询测试工单 #${idx}`,
            description: '验证队列自动轮询分派与内部日志隔离',
            queueId: 'q_tech',
            priority: 'normal',
            requesterName: '访客',
            requesterEmail: 'guest@example.com',
          }),
        }),
      )
      expect(res.status).toBe(201)
      return (await res.json()) as { ticketNo: string; trackToken: string }
    }

    const t1 = await submitPortal(1)
    const t2 = await submitPortal(2)
    const t3 = await submitPortal(3)

    const getDetail = async (no: string) => {
      const res = await handleGetTicket(
        new Request(`http://localhost/apps/helpdesk/api/tickets/${no}`, {
          headers: { Authorization: 'Bearer agent-token' },
        }),
        no,
      )
      return (await res.json()) as {
        ticket: { assigneeId: number | null }
        comments: Array<{ visibility: string; content: string }>
      }
    }

    const d1 = await getDetail(t1.ticketNo)
    const d2 = await getDetail(t2.ticketNo)
    const d3 = await getDetail(t3.ticketNo)
    expect(d1.ticket.assigneeId).toBe(10)
    expect(d2.ticket.assigneeId).toBe(20)
    expect(d3.ticket.assigneeId).toBe(10)
    expect(
      d1.comments.some(
        (c) => c.visibility === 'internal' && c.content.includes('轮询分派'),
      ),
    ).toBe(true)

    // Public tracker must NOT expose internal auto-assign log
    const pubRes = await handleGetPublicTicket(t1.trackToken)
    const pubJson = (await pubRes.json()) as {
      ticket: { comments: Array<{ content: string }> }
    }
    expect(pubJson.ticket.comments.length).toBe(0)

    await new Promise((r) => setTimeout(r, 20))
    expect(
      sent.some((m) => m.userid === 10 && m.text.includes('**【新工单已自动分派】')),
    ).toBe(true)
  })

  it('picks least_loaded agent and falls back to global agents when queue agentUserIds is empty', async () => {
    const loads = new Map<number, number>([
      [10, 3],
      [20, 1],
      [30, 1],
    ])
    expect(pickLeastLoaded([10, 20, 30], loads, null)).toBe(20)
    expect(pickLeastLoaded([10, 20, 30], loads, 20)).toBe(30)

    // Queue has empty agentUserIds -> falls back to global HELPDESK_AGENT_USER_IDS + known_admin_agent_ids
    process.env.HELPDESK_AGENT_USER_IDS = ''
    recordKnownAdminAgentId(101)
    recordKnownAdminAgentId(102)
    updateQueue('q_consult', {
      assignMode: 'least_loaded',
      agentUserIds: [],
    })

    // Give agent 101 two active tickets, agent 102 zero active tickets
    createTicket({
      title: '负载1',
      description: 'desc',
      queueId: 'q_consult',
      source: 'internal',
      requesterType: 'internal',
      requesterId: 50,
      requesterName: '员工',
      assigneeId: 101,
      assigneeName: '坐席101',
    })
    createTicket({
      title: '负载2',
      description: 'desc',
      queueId: 'q_consult',
      source: 'internal',
      requesterType: 'internal',
      requesterId: 50,
      requesterName: '员工',
      assigneeId: 101,
      assigneeName: '坐席101',
    })

    const res = await handlePortalCreateTicket(
      new Request('http://localhost/apps/helpdesk/api/portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '最闲优先回退测试',
          description: '验证空坐席队列回退全局坐席并选出最闲者 102',
          queueId: 'q_consult',
          priority: 'normal',
          requesterName: '访客',
          requesterEmail: 'guest@example.com',
        }),
      }),
    )
    expect(res.status).toBe(201)
    const created = (await res.json()) as { ticketNo: string }

    // Switch back agent-token to inspect detail
    process.env.HELPDESK_AGENT_USER_IDS = '10'
    const detailRes = await handleGetTicket(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${created.ticketNo}`, {
        headers: { Authorization: 'Bearer agent-token' },
      }),
      created.ticketNo,
    )
    const detail = (await detailRes.json()) as {
      ticket: { assigneeId: number | null }
    }
    expect(detail.ticket.assigneeId).toBe(102)
  })

  it('links, deduplicates, enriches live status, gracefully handles inaccessible tasks, and unlinks DooTask tasks', async () => {
    const tk = createTicket({
      title: '需要关联研发任务的工单',
      description: '测试双向状态关联',
      queueId: 'q_tech',
      source: 'internal',
      requesterType: 'internal',
      requesterId: 50,
      requesterName: '普通成员',
    })

    let task801Accessible = true
    setTaskClientForTesting({
      getTaskOne: async (_token, taskId) => {
        if (taskId === 801 && task801Accessible) {
          return {
            id: 801,
            name: '优化组织架构同步批次',
            projectId: 10,
            projectName: '核心研发',
            columnName: '测试中',
            completed: true,
            completeAt: '2026-12-22T01:00:00.000Z',
            flowItemName: '已完成',
            assignees: [{ userid: 10, nickname: '坐席A' }],
            updatedAt: '2026-12-22T01:00:00.000Z',
          }
        }
        return null
      },
    })

    // Regular member forbidden
    const forbiddenRes = await handleGetTicketTasks(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${tk.id}/tasks`, {
        headers: { Authorization: 'Bearer member-token' },
      }),
      tk.id,
    )
    expect(forbiddenRes.status).toBe(403)

    // Link task #801
    const link1 = await handleLinkTicketTask(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${tk.id}/tasks`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ taskId: 801 }),
      }),
      tk.id,
    )
    expect(link1.status).toBe(201)
    const link1Json = (await link1.json()) as {
      task: { taskId: number; completed: boolean; accessible: boolean }
      alreadyLinked: boolean
    }
    expect(link1Json.alreadyLinked).toBe(false)
    expect(link1Json.task.completed).toBe(true)

    // Re-linking task #801 is idempotent (deduplicated)
    const link2 = await handleLinkTicketTask(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${tk.id}/tasks`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ taskId: 801 }),
      }),
      tk.id,
    )
    expect(link2.status).toBe(200)
    const link2Json = (await link2.json()) as { alreadyLinked: boolean }
    expect(link2Json.alreadyLinked).toBe(true)

    // Simulate task deleted / inaccessible -> graceful fallback without failing list
    task801Accessible = false
    const listRes = await handleGetTicketTasks(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${tk.id}/tasks`, {
        headers: { Authorization: 'Bearer agent-token' },
      }),
      tk.id,
    )
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as {
      tasks: Array<{ taskId: number; taskTitle: string; accessible: boolean }>
    }
    expect(listJson.tasks.length).toBe(1)
    expect(listJson.tasks[0].accessible).toBe(false)
    expect(listJson.tasks[0].taskTitle).toBe('优化组织架构同步批次')

    // Unlink task #801
    const delRes = await handleUnlinkTicketTask(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${tk.id}/tasks/801`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer agent-token' },
      }),
      tk.id,
      '801',
    )
    expect(delRes.status).toBe(200)

    const afterDel = await handleGetTicketTasks(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${tk.id}/tasks`, {
        headers: { Authorization: 'Bearer agent-token' },
      }),
      tk.id,
    )
    const afterJson = (await afterDel.json()) as { tasks: Array<unknown> }
    expect(afterJson.tasks.length).toBe(0)
  })
})

describe('v0.3.0 Duplicate Ticket Merge & Portal FAQ Deflection', () => {
  beforeEach(() => {
    resetDbForTesting({ seed: false })
    process.env.HELPDESK_AGENT_USER_IDS = '10'
    setTokenVerifierForTesting(async (token) => {
      if (token === 'agent-token') {
        return {
          userid: 10,
          nickname: '坐席A',
          email: 'a@local',
          identity: ['user'],
        }
      }
      return null
    })
  })

  it('merges duplicate tickets atomically, prevents self/double merge, and isolates secrets on public tracker', async () => {
    const primary = createTicket({
      title: '主工单：登录验证码收不到',
      description: '邮件服务器发信延迟',
      queueId: 'q_account',
      source: 'portal',
      requesterType: 'external',
      requesterId: null,
      requesterName: '客户甲',
      requesterEmail: 'a@example.com',
    })
    const dup = createTicket({
      title: '重复工单：忘记密码收不到邮件',
      description: '点击忘记密码 5 分钟没收到验证码邮件',
      queueId: 'q_account',
      source: 'portal',
      requesterType: 'external',
      requesterId: null,
      requesterName: '客户乙',
      requesterEmail: 'b@example.com',
    })
    const third = createTicket({
      title: '第三条工单',
      description: '用于验证禁止合并到已合并工单',
      queueId: 'q_account',
      source: 'internal',
      requesterType: 'internal',
      requesterId: 20,
      requesterName: '员工',
    })

    // 1. Self-merge rejected (400)
    const selfRes = await handleMergeTicket(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${dup.id}/merge`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetTicketId: dup.id }),
      }),
      dup.id,
    )
    expect(selfRes.status).toBe(400)

    // 2. Valid merge
    const mergeRes = await handleMergeTicket(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${dup.id}/merge`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetTicketId: primary.id }),
      }),
      dup.id,
    )
    expect(mergeRes.status).toBe(200)
    const mergedJson = (await mergeRes.json()) as {
      ticket: { status: string; mergedIntoId: string; mergedIntoCode: string }
    }
    expect(mergedJson.ticket.status).toBe('closed')
    expect(mergedJson.ticket.mergedIntoId).toBe(primary.id)
    expect(mergedJson.ticket.mergedIntoCode).toBe(primary.ticketNo)

    // 3. Re-merging already-merged ticket rejected (400)
    const doubleRes = await handleMergeTicket(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${dup.id}/merge`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetTicketId: third.id }),
      }),
      dup.id,
    )
    expect(doubleRes.status).toBe(400)

    // 4. Merging INTO an already-merged ticket rejected (400)
    const intoMergedRes = await handleMergeTicket(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${third.id}/merge`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetTicketId: dup.id }),
      }),
      third.id,
    )
    expect(intoMergedRes.status).toBe(400)

    // 5. Primary ticket has internal note + mergedFrom entry
    const primaryDetailRes = await handleGetTicket(
      new Request(`http://localhost/apps/helpdesk/api/tickets/${primary.id}`, {
        headers: { Authorization: 'Bearer agent-token' },
      }),
      primary.id,
    )
    const primaryDetail = (await primaryDetailRes.json()) as {
      comments: Array<{ visibility: string; content: string }>
      mergedFrom: Array<{ id: string; code: string }>
    }
    expect(primaryDetail.mergedFrom.length).toBe(1)
    expect(primaryDetail.mergedFrom[0].code).toBe(dup.ticketNo)
    expect(
      primaryDetail.comments.some(
        (c) =>
          c.visibility === 'internal' &&
          c.content.includes(dup.ticketNo) &&
          c.content.includes('5 分钟没收到验证码邮件'),
      ),
    ).toBe(true)

    // 6. Public tracker on merged dup ticket shows public notice & code, NEVER leaks primary trackToken or internal notes
    const pubDupRes = await handleGetPublicTicket(dup.trackToken)
    expect(pubDupRes.status).toBe(200)
    const pubDupText = await pubDupRes.text()
    expect(pubDupText).toContain(primary.ticketNo)
    expect(pubDupText).not.toContain(primary.trackToken)
  })

  it('suggests only published FAQs, ranks matches, and tracks helpful & usage counts', async () => {
    // Create an unpublished draft FAQ that matches "PDF"
    const draftRes = await handleCreateFaq(
      new Request('http://localhost/apps/helpdesk/api/faqs', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: '内部草稿：PDF 乱码内部调试命令',
          content: '仅供内部研发使用，不得公开',
          keywords: 'PDF,乱码,内部',
          queueId: 'q_tech',
          published: false,
        }),
      }),
    )
    expect(draftRes.status).toBe(201)
    const draftFaq = ((await draftRes.json()) as { faq: { id: string } }).faq

    // Query < 2 chars returns empty
    const shortRes = await handlePortalFaqSuggest(
      new Request('http://localhost/apps/helpdesk/api/portal/faq-suggest?q=P'),
    )
    const shortJson = (await shortRes.json()) as { items: Array<unknown> }
    expect(shortJson.items.length).toBe(0)

    // Query "PDF 导出乱码" matches seeded published FAQ, NEVER returns draft FAQ
    const matchRes = await handlePortalFaqSuggest(
      new Request(
        `http://localhost/apps/helpdesk/api/portal/faq-suggest?q=${encodeURIComponent('导出 PDF 中文乱码')}&queueId=q_tech`,
      ),
    )
    const matchJson = (await matchRes.json()) as {
      items: Array<{ id: string; title: string; helpfulCount: number }>
    }
    expect(matchJson.items.length).toBeGreaterThan(0)
    expect(matchJson.items.length).toBeLessThanOrEqual(3)
    expect(matchJson.items[0].id).toBe('faq_pdf_font')
    expect(matchJson.items.some((f) => f.id === draftFaq.id)).toBe(false)

    // Helpful count increment on published FAQ
    const beforeCount = matchJson.items[0].helpfulCount
    const helpfulRes = await handlePortalFaqHelpful('faq_pdf_font')
    expect(helpfulRes.status).toBe(200)
    const helpfulJson = (await helpfulRes.json()) as { helpfulCount: number }
    expect(helpfulJson.helpfulCount).toBe(beforeCount + 1)

    // Unpublished FAQ cannot be marked helpful publicly
    const draftHelpful = await handlePortalFaqHelpful(draftFaq.id)
    expect(draftHelpful.status).toBe(404)

    // Agent FAQ citation increments usageCount
    const useRes = await handleUseFaq(
      new Request('http://localhost/apps/helpdesk/api/faqs/faq_pdf_font/use', {
        method: 'POST',
        headers: { Authorization: 'Bearer agent-token' },
      }),
      'faq_pdf_font',
    )
    expect(useRes.status).toBe(200)
    const useJson = (await useRes.json()) as { faq: { usageCount: number } }
    expect(useJson.faq.usageCount).toBe(4) // seeded 3 + 1
  })

  it('persists and clears PortalSettings logoUrl, rejects SVG logos, and builds/forwards iframe embed params', async () => {
    // 1. Reject SVG logo upload
    const svgFd = new FormData()
    svgFd.append(
      'file',
      new File(['<svg onload="alert(1)"></svg>'], 'brand.svg', {
        type: 'image/svg+xml',
      }),
    )
    const svgRes = await handleUploadPortalLogo(
      new Request('http://localhost/apps/helpdesk/api/settings/portal-logo', {
        method: 'POST',
        headers: { Authorization: 'Bearer agent-token' },
        body: svgFd,
      }),
    )
    expect(svgRes.status).toBe(400)

    // 2. Save custom title, subtitle, and logoUrl, then clear logoUrl to ""
    const saveRes = await handleUpdatePortalSettings(
      new Request('http://localhost/apps/helpdesk/api/settings/portal', {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: '星辰科技客户支持',
          subtitle: '7×24 小时快速响应',
          logoUrl: '/apps/helpdesk/api/uploads/upl_0123456789abcdef0123',
        }),
      }),
    )
    expect(saveRes.status).toBe(200)
    const saved = (await saveRes.json()) as {
      portalSettings: { title: string; subtitle: string; logoUrl: string }
    }
    expect(saved.portalSettings.title).toBe('星辰科技客户支持')
    expect(saved.portalSettings.logoUrl).toBe(
      '/apps/helpdesk/api/uploads/upl_0123456789abcdef0123',
    )

    const clearRes = await handleUpdatePortalSettings(
      new Request('http://localhost/apps/helpdesk/api/settings/portal', {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer agent-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ logoUrl: '' }),
      }),
    )
    expect(clearRes.status).toBe(200)
    const cleared = (await clearRes.json()) as {
      portalSettings: { logoUrl: string; title: string }
    }
    expect(cleared.portalSettings.logoUrl).toBe('')
    expect(cleared.portalSettings.title).toBe('星辰科技客户支持')

    // 3. Embed URL parsing, forwarding & iframe code generation
    const parsed = parseEmbedParams(
      '?embed=1&hideHeader=1&theme=dark&lang=en&queue=q_tech&tab=track',
    )
    expect(parsed).toEqual({
      embed: true,
      hideHeader: true,
      theme: 'dark',
      lang: 'en',
      queue: 'q_tech',
      tab: 'track',
    })
    expect(buildEmbedSearch(parsed)).toBe(
      '?embed=1&hideHeader=1&theme=dark&lang=en&queue=q_tech',
    )
    expect(
      buildPortalIframeUrl('https://work.example.com', {
        hideHeader: true,
        theme: 'light',
        queue: 'q_billing',
      }),
    ).toBe(
      'https://work.example.com/apps/helpdesk/portal?embed=1&hideHeader=1&theme=light&queue=q_billing',
    )
    const code = buildPortalIframeCode('https://work.example.com', {
      hideHeader: false,
      theme: 'auto',
      queue: 'default',
    })
    expect(code).toContain(
      'src="https://work.example.com/apps/helpdesk/portal?embed=1"',
    )
    expect(code).toContain('width="100%" height="680"')
  })
})
