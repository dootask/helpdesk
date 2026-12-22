import { useState } from 'react'
import { Bell, CheckCircle2, Loader2, Plus, Trash2 } from 'lucide-react'
import {
  createCannedApi,
  createQueueApi,
  deleteCannedApi,
  deleteQueueApi,
  savePortalSettingsApi,
  saveSlaPoliciesApi,
  sendTestBotNotifyApi,
} from '#/lib/api'
import { confirmAction, showToast } from '#/lib/dootask'
import { useLocale } from '#/lib/i18n'
import { PriorityBadge } from '#/components/TicketBadges'
import type {
  CannedResponse,
  PortalSettings,
  QueueItem,
  SlaPolicy,
} from '#/lib/types'

export function SettingsView({
  queues,
  slaPolicies,
  cannedResponses,
  portalSettings,
  botReady,
  onQueuesChange,
  onSlaChange,
  onCannedChange,
  onPortalChange,
}: {
  queues: Array<QueueItem>
  slaPolicies: Array<SlaPolicy>
  cannedResponses: Array<CannedResponse>
  portalSettings: PortalSettings
  botReady: boolean
  onQueuesChange: (q: Array<QueueItem>) => void
  onSlaChange: (p: Array<SlaPolicy>) => void
  onCannedChange: (c: Array<CannedResponse>) => void
  onPortalChange: (p: PortalSettings) => void
}) {
  const { t } = useLocale()
  const [localSla, setLocalSla] = useState<Array<SlaPolicy>>(slaPolicies)
  const [savingSla, setSavingSla] = useState(false)

  const [newQueueName, setNewQueueName] = useState('')
  const [newQueueColor, setNewQueueColor] = useState('#84C56A')
  const [addingQueue, setAddingQueue] = useState(false)

  const [newCannedTitle, setNewCannedTitle] = useState('')
  const [newCannedContent, setNewCannedContent] = useState('')
  const [addingCanned, setAddingCanned] = useState(false)

  const [testingBot, setTestingBot] = useState(false)
  const [localBotReady, setLocalBotReady] = useState(botReady)

  const handleSaveSla = async () => {
    setSavingSla(true)
    try {
      const res = await saveSlaPoliciesApi(localSla)
      setLocalSla(res.slaPolicies)
      onSlaChange(res.slaPolicies)
      await showToast('success', t('saved'))
    } catch (e) {
      await showToast('error', (e as Error).message)
    } finally {
      setSavingSla(false)
    }
  }

  const handleAddQueue = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newQueueName.trim()) return
    setAddingQueue(true)
    try {
      const res = await createQueueApi({
        name: newQueueName.trim(),
        description: '',
        color: newQueueColor,
      })
      onQueuesChange(res.queues)
      setNewQueueName('')
      await showToast('success', t('saved'))
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setAddingQueue(false)
    }
  }

  const handleDeleteQueue = async (q: QueueItem) => {
    const ok = await confirmAction({
      title: t('settingsQueuesTitle'),
      content: `确定删除队列「${q.name}」？该队列下的工单将自动归入默认队列。`,
      okType: 'danger',
    })
    if (!ok) return
    try {
      const res = await deleteQueueApi(q.id)
      onQueuesChange(res.queues)
      await showToast('success', t('saved'))
    } catch (err) {
      await showToast('error', (err as Error).message)
    }
  }

  const handleAddCanned = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newCannedTitle.trim() || !newCannedContent.trim()) return
    setAddingCanned(true)
    try {
      const res = await createCannedApi({
        title: newCannedTitle.trim(),
        content: newCannedContent.trim(),
        category: '通用',
      })
      onCannedChange(res.cannedResponses)
      setNewCannedTitle('')
      setNewCannedContent('')
      await showToast('success', t('saved'))
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setAddingCanned(false)
    }
  }

  const handleDeleteCanned = async (id: string, title: string) => {
    const ok = await confirmAction({
      title: t('settingsCannedTitle'),
      content: `确定删除快捷回复「${title}」？`,
      okType: 'danger',
    })
    if (!ok) return
    try {
      const res = await deleteCannedApi(id)
      onCannedChange(res.cannedResponses)
    } catch (err) {
      await showToast('error', (err as Error).message)
    }
  }

  const handleTestBot = async () => {
    setTestingBot(true)
    try {
      const res = await sendTestBotNotifyApi()
      setLocalBotReady(res.botReady)
      await showToast(
        res.sent ? 'success' : 'info',
        res.sent ? '测试告警已发送至 DooTask 对话' : '本地独立模式未连接主程序机器人',
      )
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setTestingBot(false)
    }
  }

  return (
    <div className="space-y-4 hd-safe-bottom">
      {/* SLA Policies */}
      <div className="rounded-2xl bg-[var(--block)] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[var(--text)]">
            {t('settingsSlaTitle')}
          </h3>
          <button
            type="button"
            disabled={savingSla}
            onClick={() => void handleSaveSla()}
            className="inline-flex h-8 min-w-[72px] items-center justify-center gap-1.5 rounded-lg bg-[var(--brand)] px-3 text-xs font-medium text-white hd-hover-primary"
          >
            {savingSla && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{savingSla ? t('saving') : t('save')}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {localSla.map((p, idx) => (
            <div
              key={p.priority}
              className="rounded-xl bg-[var(--block-2)] p-3 space-y-2"
            >
              <PriorityBadge priority={p.priority} />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-3)]">
                    {t('settingsSlaFr')}
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={43200}
                    value={p.firstResponseMinutes}
                    onChange={(e) => {
                      const val = Number(e.target.value) || 5
                      setLocalSla((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, firstResponseMinutes: val }
                            : item,
                        ),
                      )
                    }}
                    className="hd-input"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-3)]">
                    {t('settingsSlaRes')}
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={129600}
                    value={p.resolutionMinutes}
                    onChange={(e) => {
                      const val = Number(e.target.value) || 10
                      setLocalSla((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, resolutionMinutes: val }
                            : item,
                        ),
                      )
                    }}
                    className="hd-input"
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Portal & Bot */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-[var(--block)] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--text)]">
            {t('settingsPortalTitle')}
          </h3>
          <div className="flex items-center justify-between rounded-xl bg-[var(--block-2)] px-3.5 py-3">
            <span className="text-sm text-[var(--text)]">
              {t('settingsPortalEnabled')}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={portalSettings.enabled}
              onClick={() => {
                void savePortalSettingsApi({
                  enabled: !portalSettings.enabled,
                }).then((res) => {
                  onPortalChange(res.portalSettings)
                  void showToast('success', t('saved'))
                })
              }}
              className="hd-switch"
            />
          </div>
        </div>

        <div className="rounded-2xl bg-[var(--block)] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--text)]">
            {t('settingsBotTitle')}
          </h3>
          <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--block-2)] px-3.5 py-3">
            <div className="flex items-center gap-2 text-xs text-[var(--text-2)]">
              <CheckCircle2
                className={`h-4 w-4 shrink-0 ${
                  localBotReady
                    ? 'text-[var(--primary-text)]'
                    : 'text-[var(--text-3)]'
                }`}
              />
              <span>{localBotReady ? t('botReady') : t('botPending')}</span>
            </div>
            <button
              type="button"
              disabled={testingBot}
              onClick={() => void handleTestBot()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--fill-button)] px-3 text-xs font-medium text-[var(--text)] hd-hover-fill shrink-0"
            >
              {testingBot ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Bell className="h-3.5 w-3.5" />
              )}
              <span>{t('testBotNotify')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Queues */}
      <div className="rounded-2xl bg-[var(--block)] p-4 space-y-3">
        <h3 className="text-sm font-semibold text-[var(--text)]">
          {t('settingsQueuesTitle')}
        </h3>
        <div className="flex flex-wrap gap-2">
          {queues.map((q) => (
            <div
              key={q.id}
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--block-2)] px-3 py-2 text-xs"
            >
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: q.color }}
              />
              <span className="font-medium text-[var(--text)]">{q.name}</span>
              {queues.length > 1 && (
                <button
                  type="button"
                  onClick={() => void handleDeleteQueue(q)}
                  className="text-[var(--text-3)] hover:text-[var(--danger-text)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>

        <form
          onSubmit={(e) => void handleAddQueue(e)}
          className="flex flex-wrap items-center gap-2 pt-1"
        >
          <input
            type="color"
            value={newQueueColor}
            onChange={(e) => setNewQueueColor(e.target.value)}
            className="h-8 w-8 cursor-pointer rounded border-0 bg-transparent"
          />
          <input
            type="text"
            value={newQueueName}
            onChange={(e) => setNewQueueName(e.target.value)}
            placeholder="新队列名称..."
            className="hd-input flex-1 min-w-[160px]"
          />
          <button
            type="submit"
            disabled={addingQueue || !newQueueName.trim()}
            className="inline-flex h-10 md:h-8 items-center gap-1 rounded-lg bg-[var(--brand)] px-3 text-xs font-medium text-white hd-hover-primary disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('addQueue')}</span>
          </button>
        </form>
      </div>

      {/* Canned Responses */}
      <div className="rounded-2xl bg-[var(--block)] p-4 space-y-3">
        <h3 className="text-sm font-semibold text-[var(--text)]">
          {t('settingsCannedTitle')}
        </h3>
        <div className="space-y-2">
          {cannedResponses.map((cr) => (
            <div
              key={cr.id}
              className="flex items-start justify-between gap-2 rounded-xl bg-[var(--block-2)] p-3"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-semibold text-[var(--text)]">
                  {cr.title}
                </div>
                <p className="whitespace-pre-wrap text-xs text-[var(--text-2)]">
                  {cr.content}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleDeleteCanned(cr.id, cr.title)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-3)] hover:text-[var(--danger-text)] shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        <form
          onSubmit={(e) => void handleAddCanned(e)}
          className="space-y-2 pt-2 border-t border-[var(--separator)]"
        >
          <input
            type="text"
            value={newCannedTitle}
            onChange={(e) => setNewCannedTitle(e.target.value)}
            placeholder="快捷回复标题..."
            className="hd-input"
          />
          <textarea
            value={newCannedContent}
            onChange={(e) => setNewCannedContent(e.target.value)}
            placeholder="快捷回复正文..."
            rows={2}
            className="hd-textarea"
          />
          <button
            type="submit"
            disabled={
              addingCanned || !newCannedTitle.trim() || !newCannedContent.trim()
            }
            className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--brand)] px-3 text-xs font-medium text-white hd-hover-primary disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('addCanned')}</span>
          </button>
        </form>
      </div>
    </div>
  )
}
