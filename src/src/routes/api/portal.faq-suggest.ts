import { createFileRoute } from '@tanstack/react-router'
import { handlePortalFaqSuggest } from '#/lib/handlers/faqs'

export const Route = createFileRoute('/api/portal/faq-suggest')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        handlePortalFaqSuggest(request),
    },
  },
})
