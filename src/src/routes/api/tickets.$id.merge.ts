import { createFileRoute } from '@tanstack/react-router'
import { handleMergeTicket } from '#/lib/handlers/tickets'

export const Route = createFileRoute('/api/tickets/$id/merge')({
  server: {
    handlers: {
      POST: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleMergeTicket(request, params.id),
    },
  },
})
