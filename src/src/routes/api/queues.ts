import { createFileRoute } from '@tanstack/react-router'
import { handleCreateQueue } from '#/lib/handlers/settings'

export const Route = createFileRoute('/api/queues')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleCreateQueue(request),
    },
  },
})
