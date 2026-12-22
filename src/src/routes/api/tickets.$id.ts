import { createFileRoute } from '@tanstack/react-router'
import {
  handleDeleteTicket,
  handleGetTicket,
  handleUpdateTicket,
} from '#/lib/handlers/tickets'

export const Route = createFileRoute('/api/tickets/$id')({
  server: {
    handlers: {
      GET: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleGetTicket(request, params.id),
      PATCH: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleUpdateTicket(request, params.id),
      DELETE: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleDeleteTicket(request, params.id),
    },
  },
})
