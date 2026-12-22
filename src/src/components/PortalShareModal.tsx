import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Check, Copy, ExternalLink, X } from 'lucide-react'
import { savePortalSettingsApi } from '#/lib/api'
import { useBackLayer } from '#/lib/back-intercept'
import { copyToClipboard, showToast } from '#/lib/dootask'
import { useLocale } from '#/lib/i18n'
import type { PortalSettings } from '#/lib/types'

export function PortalShareModal({
  open,
  portalSettings,
  isAgent,
  onClose,
  onUpdated,
}: {
  open: boolean
  portalSettings: PortalSettings
  isAgent: boolean
  onClose: () => void
  onUpdated: (next: PortalSettings) => void
}) {
  const { t } = useLocale()
  const [qrUrl, setQrUrl] = useState('')
  const [copied, setCopied] = useState(false)
  const [toggling, setToggling] = useState(false)

  useBackLayer(open, onClose)

  const portalUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/apps/helpdesk/portal`
      : '/apps/helpdesk/portal'

  useEffect(() => {
    if (!open) return
    QRCode.toDataURL(portalUrl, { width: 200, margin: 1 })
      .then(setQrUrl)
      .catch(() => setQrUrl(''))
  }, [open, portalUrl])

  if (!open) return null

  const handleCopy = async () => {
    const ok = await copyToClipboard(portalUrl)
    if (ok) {
      setCopied(true)
      await showToast('success', t('copied'))
      setTimeout(() => setCopied(false), 1800)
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--mask)] px-4"
      style={{
        paddingTop: 'calc(1rem + var(--overlay-top))',
        paddingBottom: 'calc(1rem + var(--safe-area-bottom))',
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-state="open"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl bg-[var(--block)] shadow-[var(--overlay-shadow)] max-h-[calc(100dvh-2rem-var(--overlay-top)-var(--safe-area-bottom))]"
      >
        <div className="flex items-center gap-2 px-5 py-4 border-b border-[var(--separator)]">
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

        <div className="space-y-4 overflow-y-auto px-5 py-4">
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
                className="h-40 w-40 rounded-lg bg-white p-2"
              />
              <p className="text-xs text-[var(--text-2)]">{t('qrHint')}</p>
            </div>
          )}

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
