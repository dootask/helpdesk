import { createFileRoute } from '@tanstack/react-router'
import { handlePublicCsat } from '#/lib/handlers/portal'

export const Route = createFileRoute('/api/public/track/$token/csat')({
  server: {
    handlers: {
      POST: ({ request, params }: { request: Request; params: { token: string } }) =>
        handlePublicCsat(request, params.token),
    },
  },
})
