import { createFileRoute } from '@tanstack/react-router'
import { handleGetAnalytics } from '#/lib/handlers/tickets'

export const Route = createFileRoute('/api/analytics')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleGetAnalytics(request),
    },
  },
})
