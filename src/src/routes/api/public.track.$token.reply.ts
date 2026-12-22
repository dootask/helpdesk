import { createFileRoute } from '@tanstack/react-router'
import { handlePublicReply } from '#/lib/handlers/portal'

export const Route = createFileRoute('/api/public/track/$token/reply')({
  server: {
    handlers: {
      POST: ({ request, params }: { request: Request; params: { token: string } }) =>
        handlePublicReply(request, params.token),
    },
  },
})
