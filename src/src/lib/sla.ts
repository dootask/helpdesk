import type {
  SlaPolicy,
  SlaState,
  TicketPriority,
  TicketSlaStatus,
  TicketStatus,
} from '#/lib/types'

export const DEFAULT_SLA_POLICIES: Record<TicketPriority, SlaPolicy> = {
  urgent: {
    priority: 'urgent',
    firstResponseMinutes: 30,
    resolutionMinutes: 240,
  },
  high: {
    priority: 'high',
    firstResponseMinutes: 60,
    resolutionMinutes: 480,
  },
  normal: {
    priority: 'normal',
    firstResponseMinutes: 240,
    resolutionMinutes: 1440,
  },
  low: {
    priority: 'low',
    firstResponseMinutes: 480,
    resolutionMinutes: 4320,
  },
}

export const SLA_WARNING_RATIO = 0.2

export const ACTIVE_STATUSES: ReadonlyArray<TicketStatus> = [
  'open',
  'in_progress',
  'pending_customer',
]

export const ALLOWED_STATUS_TRANSITIONS: Record<
  TicketStatus,
  ReadonlyArray<TicketStatus>
> = {
  open: ['in_progress', 'pending_customer', 'resolved', 'closed'],
  in_progress: ['open', 'pending_customer', 'resolved', 'closed'],
  pending_customer: ['in_progress', 'open', 'resolved', 'closed'],
  resolved: ['closed', 'in_progress', 'open'],
  closed: ['open', 'in_progress'],
}

export function canTransitionStatus(
  from: TicketStatus,
  to: TicketStatus,
): boolean {
  if (from === to) return true
  return ALLOWED_STATUS_TRANSITIONS[from]?.includes(to) ?? false
}

export function computeSlaDeadlines(
  createdAtIso: string,
  policy: SlaPolicy,
): { firstResponseDueAt: string; resolutionDueAt: string } {
  const baseMs = new Date(createdAtIso).getTime()
  return {
    firstResponseDueAt: new Date(
      baseMs + policy.firstResponseMinutes * 60_000,
    ).toISOString(),
    resolutionDueAt: new Date(
      baseMs + policy.resolutionMinutes * 60_000,
    ).toISOString(),
  }
}

function evalSingleMetric(params: {
  createdMs: number
  dueMs: number
  completedMs: number | null
  nowMs: number
  paused?: boolean
}): SlaState {
  if (params.completedMs !== null) {
    return params.completedMs <= params.dueMs ? 'met' : 'breached'
  }
  if (params.paused) {
    return params.nowMs > params.dueMs ? 'breached' : 'ok'
  }
  const totalMs = Math.max(60_000, params.dueMs - params.createdMs)
  const remainingMs = params.dueMs - params.nowMs
  if (remainingMs <= 0) return 'breached'
  if (remainingMs <= totalMs * SLA_WARNING_RATIO) return 'warning'
  return 'ok'
}

export function evaluateTicketSla(
  input: {
    status: TicketStatus
    createdAt: string
    firstResponseDueAt: string
    firstRespondedAt: string | null
    resolutionDueAt: string
    resolvedAt: string | null
  },
  nowMs = Date.now(),
): TicketSlaStatus {
  const createdMs = new Date(input.createdAt).getTime()
  const frDueMs = new Date(input.firstResponseDueAt).getTime()
  const frDoneMs = input.firstRespondedAt
    ? new Date(input.firstRespondedAt).getTime()
    : null
  const resDueMs = new Date(input.resolutionDueAt).getTime()
  const resDoneMs = input.resolvedAt
    ? new Date(input.resolvedAt).getTime()
    : null

  const isClosedOrResolved =
    input.status === 'resolved' || input.status === 'closed'
  const isPaused = input.status === 'pending_customer'

  const firstResponse = evalSingleMetric({
    createdMs,
    dueMs: frDueMs,
    completedMs: frDoneMs ?? (isClosedOrResolved ? resDoneMs ?? nowMs : null),
    nowMs,
    paused: isPaused,
  })

  const resolution = evalSingleMetric({
    createdMs,
    dueMs: resDueMs,
    completedMs: resDoneMs ?? (isClosedOrResolved ? nowMs : null),
    nowMs,
    paused: isPaused,
  })

  let overall: SlaState = 'ok'
  if (isClosedOrResolved) {
    overall =
      firstResponse === 'breached' || resolution === 'breached'
        ? 'breached'
        : 'met'
  } else if (firstResponse === 'breached' || resolution === 'breached') {
    overall = 'breached'
  } else if (firstResponse === 'warning' || resolution === 'warning') {
    overall = 'warning'
  } else {
    overall = 'ok'
  }

  let nextDueAt: string | null = null
  let remainingMs: number | null = null
  let activeMetric: 'first_response' | 'resolution' | null = null

  if (!isClosedOrResolved) {
    if (!input.firstRespondedAt) {
      nextDueAt = input.firstResponseDueAt
      remainingMs = frDueMs - nowMs
      activeMetric = 'first_response'
    } else {
      nextDueAt = input.resolutionDueAt
      remainingMs = resDueMs - nowMs
      activeMetric = 'resolution'
    }
  }

  return {
    firstResponse,
    resolution,
    overall,
    nextDueAt,
    remainingMs,
    activeMetric,
  }
}

export function formatDurationMs(
  ms: number,
  locale: 'zh' | 'en' = 'zh',
): string {
  const abs = Math.abs(ms)
  const totalMinutes = Math.max(1, Math.round(abs / 60_000))
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const mins = totalMinutes % 60

  if (locale === 'en') {
    if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
    if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
    return `${mins}m`
  }

  if (days > 0) return hours > 0 ? `${days}天${hours}小时` : `${days}天`
  if (hours > 0) return mins > 0 ? `${hours}小时${mins}分` : `${hours}小时`
  return `${mins}分钟`
}
