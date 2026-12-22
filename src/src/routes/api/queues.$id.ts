import { createFileRoute } from '@tanstack/react-router'
import { handleDeleteQueue, handleUpdateQueue } from '#/lib/handlers/settings'

export const Route = createFileRoute('/api/queues/$id')({
  server: {
    handlers: {
      PATCH: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleUpdateQueue(request, params.id),
      DELETE: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleDeleteQueue(request, params.id),
    },
  },
})
