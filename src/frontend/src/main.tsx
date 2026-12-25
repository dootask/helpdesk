import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { DooTaskProvider, useDooTask } from '@/lib/dootask'
import { LocaleProvider } from '@/lib/i18n'
import { HelpdeskWorkbench } from '@/pages/HelpdeskWorkbench'
import { PublicPortalPage } from '@/pages/PublicPortalPage'
import { PublicTrackPage } from '@/pages/PublicTrackPage'
import '@/styles.css'

type ResolvedRoute =
  | { kind: 'workbench' }
  | { kind: 'portal' }
  | { kind: 'track'; token: string }

function resolveRoute(pathname: string): ResolvedRoute {
  const trackMatch = pathname.match(
    /(?:^|\/apps\/helpdesk)\/track\/([^/?#]+)/,
  )
  if (trackMatch?.[1]) {
    return {
      kind: 'track',
      token: decodeURIComponent(trackMatch[1]),
    }
  }
  if (/(?:^|\/apps\/helpdesk)\/portal(?:\/|$)/.test(pathname)) {
    return { kind: 'portal' }
  }
  return { kind: 'workbench' }
}

function AppToaster() {
  const { theme } = useDooTask()
  return (
    <Toaster
      position="bottom-center"
      theme={theme}
      richColors
      toastOptions={{
        style: {
          marginBottom: 'var(--safe-area-bottom)',
        },
      }}
    />
  )
}

function RootApp() {
  const route = resolveRoute(window.location.pathname)
  const isPublicPage = route.kind !== 'workbench'

  return (
    <LocaleProvider>
      <DooTaskProvider skipHost={isPublicPage}>
        {route.kind === 'portal' ? (
          <PublicPortalPage />
        ) : route.kind === 'track' ? (
          <PublicTrackPage token={route.token} />
        ) : (
          <HelpdeskWorkbench />
        )}
        <AppToaster />
      </DooTaskProvider>
    </LocaleProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RootApp />
  </StrictMode>,
)
