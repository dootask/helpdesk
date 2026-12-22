import { createFileRoute } from '@tanstack/react-router'
import { handleGetPublicTicket } from '#/lib/handlers/portal'

export const Route = createFileRoute('/api/public/track/$token')({
  server: {
    handlers: {
      GET: ({ params }: { params: { token: string } }) =>
        handleGetPublicTicket(params.token),
    },
  },
})
