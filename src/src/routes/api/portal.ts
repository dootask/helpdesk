import { createFileRoute } from '@tanstack/react-router'
import {
  handleGetPortalInfo,
  handlePortalCreateTicket,
} from '#/lib/handlers/portal'

export const Route = createFileRoute('/api/portal')({
  server: {
    handlers: {
      GET: () => handleGetPortalInfo(),
      POST: ({ request }: { request: Request }) =>
        handlePortalCreateTicket(request),
    },
  },
})
