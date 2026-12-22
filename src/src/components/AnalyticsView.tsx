import { useEffect, useState } from 'react'
import { Download, Loader2, Star } from 'lucide-react'
import { exportTicketsCsv, fetchAnalytics } from '#/lib/api'
import { showToast } from '#/lib/dootask'
import { useLocale } from '#/lib/i18n'
import { formatDurationMs } from '#/lib/sla'
import { PriorityBadge, UserChip } from '#/components/TicketBadges'
import type { AnalyticsSummary } from '#/lib/types'

export function AnalyticsView() {
  const { t, locale } = useLocale()
  const [data, setData] = useState<AnalyticsSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    setLoading(true)
    fetchAnalytics()
      .then((res) => setData(res.analytics))
      .catch((err) => void showToast('error', (err as Error).message))
      .finally(() => setLoading(false))
  }, [])

  const handleExport = async () => {
    setExporting(true)
    try {
      await exportTicketsCsv({ view: 'all' })
    } catch (e) {
      await showToast('error', (e as Error).message)
    } finally {
      setExporting(false)
    }
  }

  if (loading || !data) {
    return (
      <div className="flex py-20 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--brand)]" />
      </div>
    )
  }

  const maxQueue = Math.max(1, ...data.byQueue.map((q) => q.count))
  const maxTrend = Math.max(
    1,
    ...data.trend7d.flatMap((d) => [d.created, d.resolved]),
  )

  return (
    <div className="space-y-4 hd-safe-bottom">
      <div className="flex items-center justify-between">
        <span className="text-xs text-[var(--text-2)]">
          {t('analyticsTotal')}: {data.totalTickets}
        </span>
        <button
          type="button"
          disabled={exporting}
          onClick={() => void handleExport()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--fill-button)] px-3 text-xs font-medium text-[var(--text)] hd-hover-fill"
        >
          {exporting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          <span>{exporting ? t('exporting') : t('exportCsv')}</span>
        </button>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <KpiCard label={t('analyticsTotal')} value={String(data.totalTickets)} />
        <KpiCard
          label={t('analyticsPending')}
          value={String(data.pendingTickets)}
          accent={data.slaRiskCount > 0 ? 'danger' : undefined}
        />
        <KpiCard
          label={t('analyticsFrSla')}
          value={`${data.firstResponseSlaRate}%`}
          accent="brand"
        />
        <KpiCard
          label={t('analyticsResSla')}
          value={`${data.resolutionSlaRate}%`}
          accent="brand"
        />
        <KpiCard
          label={t('analyticsAvgRes')}
          value={
            data.avgResolutionMinutes > 0
              ? formatDurationMs(data.avgResolutionMinutes * 60_000, locale)
              : '-'
          }
        />
        <KpiCard
          label={t('analyticsCsat')}
          value={
            data.avgCsatScore !== null ? `${data.avgCsatScore} / 5` : '-'
          }
          icon={<Star className="h-4 w-4 fill-amber-400 text-amber-400" />}
        />
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Queue Breakdown */}
        <div className="rounded-2xl bg-[var(--block)] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--text)]">
            {t('analyticsByQueue')}
          </h3>
          <div className="space-y-2.5">
            {data.byQueue.map((q) => (
              <div key={q.queueId} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 text-[var(--text)]">
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: q.color }}
                    />
                    {q.queueName}
                  </span>
                  <span className="font-medium text-[var(--text-2)]">
                    {q.count}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--fill)]">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.round((q.count / maxQueue) * 100)}%`,
                      backgroundColor: q.color,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 7-Day Trend */}
        <div className="rounded-2xl bg-[var(--block)] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--text)]">
            {t('analyticsTrend7d')}
          </h3>
          <div className="flex h-40 items-end justify-between gap-2 pt-2">
            {data.trend7d.map((d) => (
              <div
                key={d.date}
                className="flex flex-1 flex-col items-center gap-1.5"
              >
                <div className="flex h-28 w-full items-end justify-center gap-1">
                  <div
                    title={`新建: ${d.created}`}
                    className="w-3 rounded-t bg-[var(--info)] transition-all"
                    style={{
                      height: `${Math.max(4, Math.round((d.created / maxTrend) * 100))}%`,
                    }}
                  />
                  <div
                    title={`解决: ${d.resolved}`}
                    className="w-3 rounded-t bg-[var(--brand)] transition-all"
                    style={{
                      height: `${Math.max(4, Math.round((d.resolved / maxTrend) * 100))}%`,
                    }}
                  />
                </div>
                <span className="text-[11px] text-[var(--text-3)]">
                  {d.date.slice(5)}
                </span>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-end gap-4 text-[11px] text-[var(--text-2)]">
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--info)]" />
              新建
            </span>
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--brand)]" />
              解决
            </span>
          </div>
        </div>
      </div>

      {/* Priority & Agent Workload */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-[var(--block)] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--text)]">
            {t('analyticsByPriority')}
          </h3>
          <div className="grid grid-cols-2 gap-2.5">
            {data.byPriority.map((p) => (
              <div
                key={p.priority}
                className="flex items-center justify-between rounded-xl bg-[var(--block-2)] px-3.5 py-2.5"
              >
                <PriorityBadge priority={p.priority} />
                <span className="text-base font-semibold text-[var(--text)]">
                  {p.count}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl bg-[var(--block)] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--text)]">
            {t('analyticsWorkload')}
          </h3>
          {data.agentWorkload.length === 0 ? (
            <p className="py-4 text-center text-xs text-[var(--text-3)]">-</p>
          ) : (
            <div className="space-y-2">
              {data.agentWorkload.map((ag) => (
                <div
                  key={ag.userid}
                  className="flex items-center justify-between rounded-xl bg-[var(--block-2)] px-3 py-2"
                >
                  <UserChip
                    userid={ag.userid}
                    name={ag.nickname}
                    avatar={ag.avatar}
                  />
                  <div className="flex items-center gap-3 text-xs text-[var(--text-2)]">
                    <span>处理中 {ag.activeCount}</span>
                    <span className="text-[var(--primary-text)] font-medium">
                      已解决 {ag.resolvedCount}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function KpiCard({
  label,
  value,
  accent,
  icon,
}: {
  label: string
  value: string
  accent?: 'brand' | 'danger'
  icon?: React.ReactNode
}) {
  return (
    <div className="rounded-2xl bg-[var(--block)] p-3.5 space-y-1">
      <div className="text-xs text-[var(--text-3)]">{label}</div>
      <div
        className={`flex items-center gap-1.5 text-xl font-bold ${
          accent === 'brand'
            ? 'text-[var(--primary-text)]'
            : accent === 'danger'
              ? 'text-[var(--danger-text)]'
              : 'text-[var(--text)]'
        }`}
      >
        {icon}
        <span>{value}</span>
      </div>
    </div>
  )
}
