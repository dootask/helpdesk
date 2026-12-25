import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Check, Code2, Copy, ExternalLink, X } from 'lucide-react'
import { AppSelect } from '@/components/AppSelect'
import { savePortalSettingsApi } from '@/lib/api'
import { useBackLayer } from '@/lib/back-intercept'
import { copyToClipboard, showToast } from '@/lib/dootask'
import { buildPortalIframeCode } from '@/lib/embed'
import { useLocale } from '@/lib/i18n'
import { useAnimatedPresence } from '@/lib/use-animated-presence'
import type { PortalSettings, QueueItem } from '@/lib/types'

export function PortalShareModal({
  open,
  portalSettings,
  queues,
  isAgent,
  onClose,
  onUpdated,
}: {
  open: boolean
  portalSettings: PortalSettings
  queues: Array<QueueItem>
  isAgent: boolean
  onClose: () => void
  onUpdated: (next: PortalSettings) => void
}) {
  const { t } = useLocale()
  const { mounted, state: animState } = useAnimatedPresence(open, 180)
  const [qrUrl, setQrUrl] = useState('')
  const [copied, setCopied] = useState(false)
  const [copiedIframe, setCopiedIframe] = useState(false)
  const [toggling, setToggling] = useState(false)

  const [hideHeader, setHideHeader] = useState(false)
  const [embedTheme, setEmbedTheme] = useState<'auto' | 'light' | 'dark'>(
    'auto',
  )
  const [embedQueue, setEmbedQueue] = useState<string>('default')

  useBackLayer(open, onClose)

  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const portalUrl = origin
    ? `${origin}/apps/helpdesk/portal`
    : '/apps/helpdesk/portal'

  const iframeCode = buildPortalIframeCode(origin, {
    hideHeader,
    theme: embedTheme,
    queue: embedQueue,
  })

  useEffect(() => {
    if (!open) return
    QRCode.toDataURL(portalUrl, { width: 200, margin: 1 })
      .then(setQrUrl)
      .catch(() => setQrUrl(''))
  }, [open, portalUrl])

  if (!mounted) return null

  const handleCopy = async () => {
    const ok = await copyToClipboard(portalUrl)
    if (ok) {
      setCopied(true)
      await showToast('success', t('copied'))
      setTimeout(() => setCopied(false), 1800)
    }
  }

  const handleCopyIframe = async () => {
    const ok = await copyToClipboard(iframeCode)
    if (ok) {
      setCopiedIframe(true)
      await showToast('success', '已复制 iframe 嵌入代码')
      setTimeout(() => setCopiedIframe(false), 1800)
    }
  }

  const handleToggle = async () => {
    setToggling(true)
    try {
      const res = await savePortalSettingsApi({
        enabled: !portalSettings.enabled,
      })
      onUpdated(res.portalSettings)
      await showToast('success', t('saved'))
    } catch (e) {
      await showToast('error', (e as Error).message)
    } finally {
      setToggling(false)
    }
  }

  return (
    <div
      data-state={animState}
      className="fixed inset-0 z-50 flex items-center justify-center hd-backdrop px-4"
      style={{
        paddingTop: 'calc(1rem + var(--overlay-top))',
        paddingBottom: 'calc(1rem + var(--safe-area-bottom))',
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-state={animState}
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-[var(--block)] shadow-[var(--overlay-shadow)] hd-modal-panel max-h-[calc(100dvh-2rem-var(--overlay-top)-var(--safe-area-bottom))]"
      >
        <div className="flex items-center gap-2 px-5 py-4 border-b border-[var(--separator)] shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-2)] hd-hover-fill"
          >
            <X className="h-4 w-4" />
          </button>
          <h2 className="text-base font-semibold text-[var(--text)]">
            {t('portalShare')}
          </h2>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {isAgent && (
            <div className="flex items-center justify-between rounded-xl bg-[var(--block-2)] px-3.5 py-3">
              <span className="text-sm font-medium text-[var(--text)]">
                {t('settingsPortalEnabled')}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={portalSettings.enabled}
                disabled={toggling}
                onClick={() => void handleToggle()}
                className="hd-switch"
              />
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-2)]">
              {t('portalLinkLabel')}
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={portalUrl}
                className="hd-input flex-1 text-xs"
              />
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex h-10 md:h-8 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-3 text-xs font-medium text-white hd-hover-primary shrink-0"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{t('copyLink')}</span>
              </button>
            </div>
          </div>

          {qrUrl && (
            <div className="flex flex-col items-center gap-2 rounded-xl bg-[var(--block-2)] p-4">
              <img
                src={qrUrl}
                alt="Portal QR"
                className="h-36 w-36 rounded-lg bg-white p-2"
              />
              <p className="text-xs text-[var(--text-2)]">{t('qrHint')}</p>
            </div>
          )}

          <div className="rounded-xl bg-[var(--block-2)] p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                <Code2 className="h-4 w-4 text-[var(--primary-text)]" />
                <span>嵌入网站（iframe）</span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyIframe()}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--primary-soft)] px-2.5 text-xs font-medium text-[var(--primary-text)] hover:bg-[var(--primary-soft-hover)]"
              >
                {copiedIframe ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>复制嵌入代码</span>
              </button>
            </div>

            <label className="flex items-start gap-2 cursor-pointer text-xs text-[var(--text)]">
              <span className="inline-flex h-5 items-center shrink-0">
                <input
                  type="checkbox"
                  checked={hideHeader}
                  onChange={(e) => setHideHeader(e.target.checked)}
                  className="h-4 w-4 accent-[var(--brand)] rounded"
                />
              </span>
              <span className="leading-5">
                隐藏门户头部（
                <code className="font-mono text-[11px]">hideHeader=1</code>）
              </span>
            </label>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <span className="block text-[11px] text-[var(--text-3)]">
                  外观主题
                </span>
                <AppSelect
                  value={embedTheme}
                  onValueChange={(v) =>
                    setEmbedTheme(v as 'auto' | 'light' | 'dark')
                  }
                  className="w-full"
                  options={[
                    { value: 'auto', label: '跟随页面' },
                    { value: 'light', label: '浅色 (light)' },
                    { value: 'dark', label: '深色 (dark)' },
                  ]}
                />
              </div>
              <div className="space-y-1">
                <span className="block text-[11px] text-[var(--text-3)]">
                  预选分类队列
                </span>
                <AppSelect
                  value={embedQueue}
                  onValueChange={setEmbedQueue}
                  className="w-full"
                  options={[
                    { value: 'default', label: '使用门户默认' },
                    ...queues.map((q) => ({
                      value: q.id,
                      label: q.name,
                      dotColor: q.color,
                    })),
                  ]}
                />
              </div>
            </div>

            <pre className="overflow-x-auto rounded-lg bg-[var(--block)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-2)] select-all whitespace-pre-wrap break-all">
              {iframeCode}
            </pre>

            <p className="text-[11px] leading-relaxed text-[var(--text-3)]">
              高度自适应：父页面可监听{' '}
              <code className="font-mono">
                window.addEventListener(&apos;message&apos;, e =&gt; ...)
              </code>
              ，当{' '}
              <code className="font-mono">
                e.data.type === &apos;dootask:helpdesk:resize&apos;
              </code>{' '}
              时同步设置{' '}
              <code className="font-mono">
                iframe.style.height = e.data.height + &apos;px&apos;
              </code>
              。
            </p>
          </div>

          <div className="flex justify-end">
            <a
              href="/apps/helpdesk/portal"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--fill-button)] px-3.5 text-xs font-medium text-[var(--text)] hd-hover-fill"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>{t('openInNewTab')}</span>
            </a>
          </div>
        </div>
      </div>
    </div>
  )
}
