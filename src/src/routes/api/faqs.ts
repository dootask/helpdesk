import { createFileRoute } from '@tanstack/react-router'
import { handleCreateFaq, handleListFaqs } from '#/lib/handlers/faqs'

export const Route = createFileRoute('/api/faqs')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleListFaqs(request),
      POST: ({ request }: { request: Request }) => handleCreateFaq(request),
    },
  },
})
