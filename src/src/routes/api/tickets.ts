import { createFileRoute } from '@tanstack/react-router'
import { handleCreateTicket, handleListTickets } from '#/lib/handlers/tickets'

export const Route = createFileRoute('/api/tickets')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleListTickets(request),
      POST: ({ request }: { request: Request }) => handleCreateTicket(request),
    },
  },
})
