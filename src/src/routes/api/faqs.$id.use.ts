import { createFileRoute } from '@tanstack/react-router'
import { handleUseFaq } from '#/lib/handlers/faqs'

export const Route = createFileRoute('/api/faqs/$id/use')({
  server: {
    handlers: {
      POST: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleUseFaq(request, params.id),
    },
  },
})
