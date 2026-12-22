import { createFileRoute } from '@tanstack/react-router'
import { handleSubmitCsat } from '#/lib/handlers/tickets'

export const Route = createFileRoute('/api/tickets/$id/csat')({
  server: {
    handlers: {
      POST: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleSubmitCsat(request, params.id),
    },
  },
})
