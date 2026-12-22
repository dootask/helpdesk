import { createFileRoute } from '@tanstack/react-router'
import { handleAddComment } from '#/lib/handlers/tickets'

export const Route = createFileRoute('/api/tickets/$id/comments')({
  server: {
    handlers: {
      POST: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleAddComment(request, params.id),
    },
  },
})
