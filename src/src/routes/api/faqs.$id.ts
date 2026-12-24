import { createFileRoute } from '@tanstack/react-router'
import { handleDeleteFaq, handleUpdateFaq } from '#/lib/handlers/faqs'

export const Route = createFileRoute('/api/faqs/$id')({
  server: {
    handlers: {
      PATCH: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleUpdateFaq(request, params.id),
      DELETE: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleDeleteFaq(request, params.id),
    },
  },
})
