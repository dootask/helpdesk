import { createFileRoute } from '@tanstack/react-router'
import { handleUpdatePortalSettings } from '#/lib/handlers/settings'

export const Route = createFileRoute('/api/settings/portal')({
  server: {
    handlers: {
      PUT: ({ request }: { request: Request }) =>
        handleUpdatePortalSettings(request),
    },
  },
})
