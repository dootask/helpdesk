import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { ArrowLeft, Headset, Loader2, Send, Star } from 'lucide-react'
import {
  fetchPublicTicket,
  postPublicCsat,
  postPublicReply,
  uploadAttachment,
} from '#/lib/api'
import { showToast } from '#/lib/dootask'
import { useLocale } from '#/lib/i18n'
import {
  AttachmentList,
  PriorityBadge,
  SlaBadge,
  StatusBadge,
  UploadButton,
} from '#/components/TicketBadges'
import type { PublicTicketView, UploadedFileRef } from '#/lib/types'

export const Route = createFileRoute('/track/$token')({
  component: PublicTrackPage,
})

function formatTime(iso?: string | null): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function PublicTrackPage() {
  const { token } = Route.useParams()
  const { t } = useLocale()

  const [ticket, setTicket] = useState<PublicTicketView | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFoundErr, setNotFoundErr] = useState(false)

  const [replyText, setReplyText] = useState('')
  const [replyFiles, setReplyFiles] = useState<Array<UploadedFileRef>>([])
  const [uploading, setUploading] = useState(false)
  const [sending, setSending] = useState(false)

  const [csatScore, setCsatScore] = useState(5)
  const [csatComment, setCsatComment] = useState('')
  const [csatSaving, setCsatSaving] = useState(false)

  useEffect(() => {
    setLoading(true)
    setNotFoundErr(false)
    fetchPublicTicket(token)
      .then((res) => setTicket(res.ticket))
      .catch(() => setNotFoundErr(true))
      .finally(() => setLoading(false))
  }, [token])

  const handleUpload = async (files: FileList) => {
    setUploading(true)
    try {
      const added: Array<UploadedFileRef> = []
      for (const f of Array.from(files).slice(0, 6)) {
        const res = await uploadAttachment(f, { isPublic: true })
        added.push(res.file)
      }
      setReplyFiles((prev) => [...prev, ...added].slice(0, 6))
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setUploading(false)
    }
  }

  const handleFollowUp = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!replyText.trim() && replyFiles.length === 0) return
    setSending(true)
    try {
      const res = await postPublicReply(token, {
        content: replyText.trim(),
        attachments: replyFiles,
      })
      setTicket(res.ticket)
      setReplyText('')
      setReplyFiles([])
      await showToast('success', t('saved'))
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setSending(false)
    }
  }

  const handleCsat = async () => {
    setCsatSaving(true)
    try {
      const res = await postPublicCsat(token, {
        score: csatScore,
        comment: csatComment,
      })
      setTicket(res.ticket)
      await showToast('success', t('csatThanks'))
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setCsatSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--canvas)]">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--brand)]" />
      </div>
    )
  }

  if (notFoundErr || !ticket) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center bg-[var(--canvas)] px-4 text-center space-y-4">
        <Headset className="h-10 w-10 text-[var(--text-3)]" />
        <p className="text-sm text-[var(--text-2)]">{t('trackNotFound')}</p>
        <a
          href="/apps/helpdesk/portal"
          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--brand)] px-4 text-sm font-medium text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          返回自助门户
        </a>
      </div>
    )
  }

  return (
    <div className="min-h-dvh bg-[var(--canvas)] px-4 py-6 md:py-10">
      <div className="mx-auto w-full max-w-2xl space-y-4">
        <div className="flex items-center justify-between">
          <a
            href="/apps/helpdesk/portal"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-2)] hover:text-[var(--text)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回自助门户
          </a>
          <span className="font-mono text-xs font-semibold text-[var(--text-2)]">
            {ticket.ticketNo}
          </span>
        </div>

        {/* Summary Card */}
        <div className="rounded-2xl bg-[var(--block)] p-5 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={ticket.status} />
            <PriorityBadge priority={ticket.priority} />
            <SlaBadge sla={ticket.slaStatus} />
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--fill)] px-2.5 py-0.5 text-xs text-[var(--text-2)]">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: ticket.queueColor }}
              />
              {ticket.queueName}
            </span>
          </div>

          <h1 className="text-lg font-bold text-[var(--text)]">
            {ticket.title}
          </h1>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--text-2)]">
            {ticket.description}
          </p>
          <AttachmentList attachments={ticket.attachments} />

          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 pt-3 border-t border-[var(--separator)] text-xs text-[var(--text-3)]">
            <div>提交人：{ticket.requesterName}</div>
            <div>受理坐席：{ticket.assigneeName}</div>
            <div>提交时间：{formatTime(ticket.createdAt)}</div>
            <div>
              {t('slaResolution')}：
              {ticket.resolvedAt
                ? `${t('slaCompleted')} (${formatTime(ticket.resolvedAt)})`
                : formatTime(ticket.resolutionDueAt)}
            </div>
          </div>
        </div>

        {/* CSAT Rating when Resolved/Closed */}
        {(ticket.status === 'resolved' || ticket.status === 'closed') && (
          <div className="rounded-2xl bg-[var(--block)] p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[var(--text)]">
              {t('csatTitle')}
            </h2>
            {ticket.csatScore !== null ? (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Star
                      key={n}
                      className={`h-5 w-5 ${
                        n <= (ticket.csatScore ?? 0)
                          ? 'fill-amber-400 text-amber-400'
                          : 'text-[var(--text-4)]'
                      }`}
                    />
                  ))}
                </div>
                <p className="text-xs text-[var(--text-2)]">
                  {ticket.csatComment || t('csatThanks')}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-[var(--text-2)]">{t('csatPrompt')}</p>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setCsatScore(n)}
                      className="p-1"
                    >
                      <Star
                        className={`h-6 w-6 ${
                          n <= csatScore
                            ? 'fill-amber-400 text-amber-400'
                            : 'text-[var(--text-4)]'
                        }`}
                      />
                    </button>
                  ))}
                </div>
                <textarea
                  value={csatComment}
                  onChange={(e) => setCsatComment(e.target.value)}
                  placeholder={t('csatCommentPlaceholder')}
                  rows={2}
                  className="hd-textarea"
                />
                <button
                  type="button"
                  disabled={csatSaving}
                  onClick={() => void handleCsat()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--brand)] px-4 text-xs font-medium text-white hd-hover-primary"
                >
                  {csatSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{t('csatSubmit')}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Public Timeline */}
        <div className="rounded-2xl bg-[var(--block)] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-[var(--text)]">
            {t('timelineTitle')} ({ticket.comments.length})
          </h2>
          {ticket.comments.length === 0 ? (
            <p className="py-4 text-center text-xs text-[var(--text-3)]">
              {t('noComments')}
            </p>
          ) : (
            <div className="space-y-3">
              {ticket.comments.map((c) => (
                <div
                  key={c.id}
                  className="rounded-xl bg-[var(--block-2)] p-3.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[var(--text)]">
                      {c.authorName}
                    </span>
                    <span className="text-[var(--text-3)]">
                      {formatTime(c.createdAt)}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--text-2)]">
                    {c.content}
                  </p>
                  <AttachmentList attachments={c.attachments} />
                </div>
              ))}
            </div>
          )}

          {ticket.status !== 'closed' && (
            <form
              onSubmit={(e) => void handleFollowUp(e)}
              className="pt-3 border-t border-[var(--separator)] space-y-2.5"
            >
              <label className="block text-xs font-medium text-[var(--text-2)]">
                {t('trackFollowUpTitle')}
              </label>
              <textarea
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                placeholder={t('trackFollowUpPlaceholder')}
                rows={3}
                className="hd-textarea"
              />
              <AttachmentList
                attachments={replyFiles}
                onRemove={(id) =>
                  setReplyFiles((prev) => prev.filter((f) => f.id !== id))
                }
              />
              <div className="flex items-center justify-between">
                <UploadButton
                  uploading={uploading}
                  onSelectFiles={(fl) => void handleUpload(fl)}
                />
                <button
                  type="submit"
                  disabled={
                    sending ||
                    uploading ||
                    (!replyText.trim() && replyFiles.length === 0)
                  }
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--brand)] px-4 text-xs font-medium text-white hd-hover-primary disabled:opacity-50"
                >
                  {sending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  <span>{sending ? t('sending') : t('trackSendFollowUp')}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
