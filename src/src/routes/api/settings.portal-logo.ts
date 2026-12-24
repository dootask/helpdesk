import { createFileRoute } from '@tanstack/react-router'
import { handleUploadPortalLogo } from '#/lib/handlers/settings'

export const Route = createFileRoute('/api/settings/portal-logo')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        handleUploadPortalLogo(request),
    },
  },
})
