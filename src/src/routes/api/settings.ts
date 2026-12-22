import { createFileRoute } from '@tanstack/react-router'
import { handleGetSettings } from '#/lib/handlers/settings'

export const Route = createFileRoute('/api/settings')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleGetSettings(request),
    },
  },
})
