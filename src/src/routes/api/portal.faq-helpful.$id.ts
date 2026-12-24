import { createFileRoute } from '@tanstack/react-router'
import { handlePortalFaqHelpful } from '#/lib/handlers/faqs'

export const Route = createFileRoute('/api/portal/faq-helpful/$id')({
  server: {
    handlers: {
      POST: ({ params }: { params: { id: string } }) =>
        handlePortalFaqHelpful(params.id),
    },
  },
})
