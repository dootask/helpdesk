import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { DEFAULT_SLA_POLICIES } from '#/lib/sla'

const DB_SYMBOL = Symbol.for('helpdesk.db.singleton')

function resolveDbPath(): string {
  if (process.env.HELPDESK_DB_PATH) {
    return process.env.HELPDESK_DB_PATH
  }
  const prodDir = '/app/data'
  if (process.env.NODE_ENV === 'production' || fs.existsSync(prodDir)) {
    return path.join(prodDir, 'helpdesk.db')
  }
  return path.join(process.cwd(), 'data', 'helpdesk.db')
}

function initSchema(db: Database.Database): void {
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  db.exec(`
    CREATE TABLE IF NOT EXISTS queues (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#84C56A',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sla_policies (
      priority TEXT PRIMARY KEY,
      first_response_minutes INTEGER NOT NULL,
      resolution_minutes INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS canned_responses (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '通用',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY,
      ticket_no TEXT NOT NULL UNIQUE,
      track_token TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      priority TEXT NOT NULL DEFAULT 'normal',
      queue_id TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'internal',
      requester_type TEXT NOT NULL DEFAULT 'internal',
      requester_id INTEGER,
      requester_name TEXT NOT NULL DEFAULT '',
      requester_email TEXT NOT NULL DEFAULT '',
      requester_avatar TEXT NOT NULL DEFAULT '',
      assignee_id INTEGER,
      assignee_name TEXT NOT NULL DEFAULT '',
      assignee_avatar TEXT NOT NULL DEFAULT '',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      first_response_due_at TEXT NOT NULL,
      first_responded_at TEXT,
      resolution_due_at TEXT NOT NULL,
      resolved_at TEXT,
      closed_at TEXT,
      sla_fr_warned_at TEXT,
      sla_fr_breached_at TEXT,
      sla_res_warned_at TEXT,
      sla_res_breached_at TEXT,
      csat_score INTEGER,
      csat_comment TEXT NOT NULL DEFAULT '',
      csat_submitted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tickets_status_updated
      ON tickets(status, updated_at DESC);

    CREATE INDEX IF NOT EXISTS idx_tickets_assignee_status
      ON tickets(assignee_id, status);

    CREATE INDEX IF NOT EXISTS idx_tickets_requester
      ON tickets(requester_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_tickets_queue
      ON tickets(queue_id);

    CREATE TABLE IF NOT EXISTS ticket_comments (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      visibility TEXT NOT NULL DEFAULT 'public',
      author_type TEXT NOT NULL DEFAULT 'agent',
      author_id INTEGER,
      author_name TEXT NOT NULL DEFAULT '',
      author_avatar TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_comments_ticket_created
      ON ticket_comments(ticket_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS sys_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS uploaded_files (
      id TEXT PRIMARY KEY,
      ticket_id TEXT,
      kind TEXT NOT NULL,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_task_links (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      task_id INTEGER NOT NULL,
      task_title TEXT NOT NULL DEFAULT '',
      project_id INTEGER,
      project_name TEXT NOT NULL DEFAULT '',
      linked_by INTEGER,
      created_at TEXT NOT NULL,
      UNIQUE(ticket_id, task_id)
    );

    CREATE INDEX IF NOT EXISTS idx_task_links_ticket
      ON ticket_task_links(ticket_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS faq_articles (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      keywords TEXT NOT NULL DEFAULT '',
      queue_id TEXT,
      published INTEGER NOT NULL DEFAULT 1,
      helpful_count INTEGER NOT NULL DEFAULT 0,
      usage_count INTEGER NOT NULL DEFAULT 0,
      updated_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_faq_published_updated
      ON faq_articles(published, updated_at DESC);
  `)

  migrateSchema(db)
}

function migrateSchema(db: Database.Database): void {
  const queueCols = new Set(
    (
      db.prepare('PRAGMA table_info(queues)').all() as Array<{ name: string }>
    ).map((c) => c.name),
  )

  if (!queueCols.has('assign_mode')) {
    db.exec(
      "ALTER TABLE queues ADD COLUMN assign_mode TEXT NOT NULL DEFAULT 'manual'",
    )
  }
  if (!queueCols.has('agent_user_ids')) {
    db.exec(
      "ALTER TABLE queues ADD COLUMN agent_user_ids TEXT NOT NULL DEFAULT '[]'",
    )
  }
  if (!queueCols.has('last_assigned_user_id')) {
    db.exec('ALTER TABLE queues ADD COLUMN last_assigned_user_id INTEGER')
  }

  const ticketCols = new Set(
    (
      db.prepare('PRAGMA table_info(tickets)').all() as Array<{ name: string }>
    ).map((c) => c.name),
  )

  if (!ticketCols.has('merged_into_id')) {
    db.exec('ALTER TABLE tickets ADD COLUMN merged_into_id TEXT')
  }
  if (!ticketCols.has('merged_into_code')) {
    db.exec('ALTER TABLE tickets ADD COLUMN merged_into_code TEXT')
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_tickets_merged_into ON tickets(merged_into_id)',
  )
}

function ensureDefaults(db: Database.Database): void {
  const nowIso = new Date().toISOString()

  const insertPolicy = db.prepare(`
    INSERT OR IGNORE INTO sla_policies (priority, first_response_minutes, resolution_minutes)
    VALUES (?, ?, ?)
  `)
  for (const p of Object.values(DEFAULT_SLA_POLICIES)) {
    insertPolicy.run(p.priority, p.firstResponseMinutes, p.resolutionMinutes)
  }

  const queueCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM queues').get() as { cnt: number }
  ).cnt
  if (queueCount === 0) {
    const insertQueue = db.prepare(`
      INSERT INTO queues (id, name, description, color, sort_order, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    insertQueue.run('q_tech', '技术故障', '系统报错、接口异常、功能故障排查', '#F04A4A', 1, nowIso)
    insertQueue.run('q_account', '账号与权限', '登录异常、角色授权、SSO 与组织架构同步', '#2F7AE5', 2, nowIso)
    insertQueue.run('q_consult', '需求咨询', '产品使用指导、功能建议与定制集成咨询', '#84C56A', 3, nowIso)
    insertQueue.run('q_billing', '账单与商务', '企业授权、发票开具、续费与商务合作', '#F5A524', 4, nowIso)
  }

  const cannedCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM canned_responses').get() as { cnt: number }
  ).cnt
  if (cannedCount === 0) {
    const insertCanned = db.prepare(`
      INSERT INTO canned_responses (id, title, content, category, created_at)
      VALUES (?, ?, ?, ?, ?)
    `)
    insertCanned.run(
      'cr_received',
      '已收到并开始排查',
      '您好，我们已收到您的工单并分配给工程师处理。当前正在定位问题根因，有进展将第一时间同步您。',
      '首次响应',
      nowIso,
    )
    insertCanned.run(
      'cr_need_info',
      '补充复现步骤与截图',
      '您好，为了更快为您定位问题，请帮忙补充以下信息：\n1. 操作发生的大致时间\n2. 浏览器或客户端版本号\n3. 报错截图或完整错误提示',
      '排查沟通',
      nowIso,
    )
    insertCanned.run(
      'cr_fixed',
      '问题已修复请验证',
      '您好，相关问题已完成修复并上线，请刷新页面或重启客户端后验证。如确认正常，欢迎在下方为我们进行满意度评价；若仍有疑问请直接追问。',
      '结单回复',
      nowIso,
    )
    insertCanned.run(
      'cr_permission',
      '权限已开通指引',
      '您好，您申请的对应权限已审批并开通，请重新登录后即可生效。如有其他权限调整需求请随时告知。',
      '账号权限',
      nowIso,
    )
  }

  const portalRow = db
    .prepare("SELECT value FROM sys_settings WHERE key = 'portal_settings'")
    .get() as { value: string } | undefined
  if (!portalRow) {
    db.prepare(
      "INSERT OR IGNORE INTO sys_settings (key, value) VALUES ('portal_settings', ?)",
    ).run(
      JSON.stringify({
        enabled: true,
        title: '自助服务与工单提交门户',
        subtitle: '无需登录即可提交支持请求，并通过专属查询码实时跟踪处理进展。',
        defaultQueueId: 'q_tech',
      }),
    )
  }

  const faqCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM faq_articles').get() as {
      cnt: number
    }
  ).cnt
  if (faqCount === 0) {
    const insertFaq = db.prepare(`
      INSERT INTO faq_articles (
        id, title, content, keywords, queue_id, published, helpful_count, usage_count, updated_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, NULL, ?, ?)
    `)
    insertFaq.run(
      'faq_reset_pwd',
      '如何重置登录密码与解锁账号',
      '1. 在登录页点击「忘记密码」，输入绑定的企业邮箱获取 6 位验证码即可自助重置。\n2. 若连续输错密码 5 次触发临时锁定，请等待 15 分钟自动解锁，或联系团队管理员在「系统管理 → 成员管理」中一键解锁。',
      '密码,重置,登录,解锁,账号,忘记密码,password,login',
      'q_account',
      12,
      5,
      nowIso,
      nowIso,
    )
    insertFaq.run(
      'faq_pdf_font',
      '导出 PDF 中文乱码或格式异常排查',
      '1. 请确认服务端容器已安装中文字体包（如 fonts-noto-cjk）并在导出前刷新页面。\n2. 若使用浏览器「打印另存为 PDF」，建议切换至最新版 Chrome / Edge 并勾选「背景图形」。\n3. 如仍有异常，请提供导出时间与样例截图，我们将协助核查模板渲染日志。',
      'PDF,导出,乱码,中文,字体,报表,格式,export',
      'q_tech',
      8,
      3,
      nowIso,
      nowIso,
    )
    insertFaq.run(
      'faq_mobile_push',
      '移动端收不到推送通知排查步骤',
      '1. 检查手机系统「设置 → 通知」中是否已允许 DooTask 发送横幅与锁屏通知。\n2. 安卓设备请将 DooTask 加入电池优化白名单并允许后台自启动；iOS 设备请确认未开启专注/勿扰模式。\n3. 在 DooTask 客户端「我的 → 消息通知」中确认未开启「桌面在线时静音移动端」。',
      '推送,通知,iOS,Android,移动端,收不到,延迟,App,push',
      'q_tech',
      15,
      4,
      nowIso,
      nowIso,
    )
    insertFaq.run(
      'faq_perm_apply',
      '如何申请开通项目/知识库权限',
      '1. 项目成员权限：请联系对应项目的负责人，在项目右上角「设置 → 成员管理」中直接邀请加入。\n2. 知识库与 SSO 权限：请确认所属部门已同步至组织架构；如需跨部门只读或编辑权限，请在工单中注明目标空间名称与所需角色（只读/编辑/管理）。',
      '权限,项目,知识库,SSO,GitLab,开通,申请,成员,permission',
      'q_account',
      6,
      2,
      nowIso,
      nowIso,
    )
  }
}

function offsetMinutesIso(deltaMinutes: number): string {
  return new Date(Date.now() + deltaMinutes * 60_000).toISOString()
}

function seedTicketsIfEmpty(db: Database.Database): void {
  if (process.env.HELPDESK_SKIP_SEED === 'true') return
  const cnt = (
    db.prepare('SELECT COUNT(*) AS cnt FROM tickets').get() as { cnt: number }
  ).cnt
  if (cnt > 0) return

  const insertTicket = db.prepare(`
    INSERT INTO tickets (
      id, ticket_no, track_token, title, description, status, priority, queue_id,
      source, requester_type, requester_id, requester_name, requester_email, requester_avatar,
      assignee_id, assignee_name, assignee_avatar, attachments_json,
      first_response_due_at, first_responded_at, resolution_due_at, resolved_at, closed_at,
      csat_score, csat_comment, csat_submitted_at, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?
    )
  `)

  const insertComment = db.prepare(`
    INSERT INTO ticket_comments (
      id, ticket_id, visibility, author_type, author_id, author_name, author_avatar,
      content, attachments_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const tx = db.transaction(() => {
    // 1. External portal ticket (open, fixed trackToken: demo-track-1001, has public reply + internal note)
    insertTicket.run(
      'tkt_demo_1001',
      'HD-1001',
      'demo-track-1001',
      '企业微信回调同步组织架构偶尔超时',
      '我们在 DooTask 配置了企业微信通讯录同步，每天早上 9 点全量同步时偶尔提示网关超时（504），手动点一次又能成功，麻烦协助排查日志。',
      'open',
      'high',
      'q_tech',
      'portal',
      'external',
      null,
      '林晨（星辰科技）',
      'linchen@star-tech.example.com',
      '',
      1,
      '系统坐席',
      '',
      '[]',
      offsetMinutesIso(35),
      offsetMinutesIso(-15),
      offsetMinutesIso(420),
      null,
      null,
      null,
      '',
      null,
      offsetMinutesIso(-25),
      offsetMinutesIso(-10),
    )
    insertComment.run(
      'cmt_demo_1001_1',
      'tkt_demo_1001',
      'public',
      'agent',
      1,
      '系统坐席',
      '',
      '您好林先生，已收到您反馈的组织架构同步超时问题。我们正在查看早高峰定时同步任务的网关超时配置，预计 2 小时内给出排查结论。',
      '[]',
      offsetMinutesIso(-15),
    )
    insertComment.run(
      'cmt_demo_1001_2',
      'tkt_demo_1001',
      'internal',
      'agent',
      1,
      '系统坐席',
      '',
      '【内部备注】已检查租户规模约 1800 人，怀疑 nginx proxy_read_timeout 仅 60s，需联系后端研发确认异步分批队列。',
      '[]',
      offsetMinutesIso(-10),
    )

    // 2. In-progress P0 ticket with SLA warning (< 20% remaining)
    insertTicket.run(
      'tkt_demo_1002',
      'HD-1002',
      'demo-track-1002',
      '生产环境导出月度报表 PDF 出现中文乱码',
      '财务部反馈今天上午导出 11 月费用统计 PDF 时，表头中文全部变成方块，英文和数字显示正常，下午 3 点前需要提交董事会。',
      'in_progress',
      'urgent',
      'q_tech',
      'internal',
      'internal',
      2,
      '周敏',
      'zhoumin@company.local',
      '',
      1,
      '系统坐席',
      '',
      '[]',
      offsetMinutesIso(-180),
      offsetMinutesIso(-195),
      offsetMinutesIso(25), // < 20% of 240m -> warning
      null,
      null,
      null,
      '',
      null,
      offsetMinutesIso(-215),
      offsetMinutesIso(-20),
    )
    insertComment.run(
      'cmt_demo_1002_1',
      'tkt_demo_1002',
      'public',
      'agent',
      1,
      '系统坐席',
      '',
      '已紧急定位：最新容器镜像缺少中文字体包（fonts-noto-cjk），研发正在热更新镜像，预计 20 分钟内恢复。',
      '[]',
      offsetMinutesIso(-195),
    )
    insertComment.run(
      'cmt_demo_1002_2',
      'tkt_demo_1002',
      'internal',
      'agent',
      1,
      '系统坐席',
      '',
      '【内部备注】已同步运维团队构建补丁包，建议同步转一个 DooTask 研发任务补齐 CI 字体检查。',
      '[]',
      offsetMinutesIso(-20),
    )

    // 3. Pending customer ticket
    insertTicket.run(
      'tkt_demo_1003',
      'HD-1003',
      'demo-track-1003',
      '新入职研发同事开通 GitLab SSO 与项目只读权限',
      '新同事张浩（zhanghao@company.local）已入职，需开通代码库 SSO 登录及「核心产品」项目成员权限。',
      'pending_customer',
      'normal',
      'q_account',
      'internal',
      'internal',
      3,
      '陈宇',
      'chenyu@company.local',
      '',
      1,
      '系统坐席',
      '',
      '[]',
      offsetMinutesIso(-600),
      offsetMinutesIso(-720),
      offsetMinutesIso(720),
      null,
      null,
      null,
      '',
      null,
      offsetMinutesIso(-780),
      offsetMinutesIso(-120),
    )
    insertComment.run(
      'cmt_demo_1003_1',
      'tkt_demo_1003',
      'public',
      'agent',
      1,
      '系统坐席',
      '',
      '您好，GitLab SSO 账号已初始化完成，请确认张浩是否需要同时加入「移动端子项目」仓库组？',
      '[]',
      offsetMinutesIso(-720),
    )

    // 4. Resolved ticket with 5-star CSAT
    insertTicket.run(
      'tkt_demo_1004',
      'HD-1004',
      'demo-track-1004',
      '咨询年度企业版增购 50 个席位与增值税专票开具',
      '我们团队近期扩编，计划在现有年度订阅基础上增购 50 个席位，请问按剩余周期折算的费用如何计算，以及开票需要提供哪些资料？',
      'resolved',
      'normal',
      'q_billing',
      'portal',
      'external',
      null,
      '王雪（云帆互联）',
      'wangxue@yunfan.example.com',
      '',
      1,
      '系统坐席',
      '',
      '[]',
      offsetMinutesIso(-2600),
      offsetMinutesIso(-2800),
      offsetMinutesIso(-1440),
      offsetMinutesIso(-2100),
      null,
      5,
      '响应非常迅速，报价单和开票指引清晰明了，点赞！',
      offsetMinutesIso(-1900),
      offsetMinutesIso(-2880),
      offsetMinutesIso(-1900),
    )
    insertComment.run(
      'cmt_demo_1004_1',
      'tkt_demo_1004',
      'public',
      'agent',
      1,
      '系统坐席',
      '',
      '您好王女士，增购席位按剩余服务天数折算，已将正式报价单与专票信息模板发至您的邮箱，确认后即可为您即时扩容。',
      '[]',
      offsetMinutesIso(-2800),
    )

    // 5. Unassigned P0 SLA breached ticket
    insertTicket.run(
      'tkt_demo_1005',
      'HD-1005',
      'demo-track-1005',
      '移动端 iOS App 推送通知偶发延迟超过 10 分钟',
      '多名销售同事反馈 iOS 端在后台静默 1 小时后，新消息推送会延迟 10-15 分钟才弹出，重启 App 后正常。',
      'open',
      'urgent',
      'q_tech',
      'internal',
      'internal',
      4,
      '赵琳',
      'zhaolin@company.local',
      '',
      null,
      '',
      '',
      '[]',
      offsetMinutesIso(-20), // breached first response!
      null,
      offsetMinutesIso(190),
      null,
      null,
      null,
      '',
      null,
      offsetMinutesIso(-50),
      offsetMinutesIso(-50),
    )

    // 6. Closed ticket with 4-star CSAT
    insertTicket.run(
      'tkt_demo_1006',
      'HD-1006',
      'demo-track-1006',
      '希望支持将工单自动同步到项目看板的自定义列',
      '目前转为 DooTask 任务非常好用，想咨询后续是否支持按工单队列自动匹配默认项目和看板列？',
      'closed',
      'low',
      'q_consult',
      'internal',
      'internal',
      5,
      '刘洋',
      'liuyang@company.local',
      '',
      1,
      '系统坐席',
      '',
      '[]',
      offsetMinutesIso(-5000),
      offsetMinutesIso(-5400),
      offsetMinutesIso(-1400),
      offsetMinutesIso(-4200),
      offsetMinutesIso(-3800),
      4,
      '需求已记录，期待后续版本上线。',
      offsetMinutesIso(-3900),
      offsetMinutesIso(-5500),
      offsetMinutesIso(-3800),
    )
    insertComment.run(
      'cmt_demo_1006_1',
      'tkt_demo_1006',
      'public',
      'agent',
      1,
      '系统坐席',
      '',
      '感谢建议！该需求已纳入 Q2 路由规划，届时将支持按队列配置默认协作项目与自动化规则。',
      '[]',
      offsetMinutesIso(-5400),
    )

    db.prepare(
      "INSERT OR REPLACE INTO sys_settings (key, value) VALUES ('ticket_seq', '1006')",
    ).run()
  })

  tx()
}

export function getDb(): Database.Database {
  const g = globalThis as unknown as Record<symbol, Database.Database | undefined>
  if (g[DB_SYMBOL]) {
    return g[DB_SYMBOL]!
  }

  const dbPath = resolveDbPath()
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = new Database(dbPath)
  initSchema(db)
  ensureDefaults(db)
  seedTicketsIfEmpty(db)

  g[DB_SYMBOL] = db
  return db
}

/** 仅用于单元测试重置内存库 */
export function resetDbForTesting(
  options?: { seed?: boolean },
): Database.Database {
  const g = globalThis as unknown as Record<symbol, Database.Database | undefined>
  if (g[DB_SYMBOL]) {
    try {
      g[DB_SYMBOL]!.close()
    } catch {
      // ignore
    }
  }
  const db = new Database(':memory:')
  initSchema(db)
  ensureDefaults(db)
  if (options?.seed) {
    seedTicketsIfEmpty(db)
  }
  g[DB_SYMBOL] = db
  return db
}
