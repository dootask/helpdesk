import { createFileRoute } from '@tanstack/react-router'
import {
  handleGetTicketTasks,
  handleLinkTicketTask,
} from '#/lib/handlers/tasks'

export const Route = createFileRoute('/api/tickets/$id/tasks')({
  server: {
    handlers: {
      GET: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleGetTicketTasks(request, params.id),
      POST: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleLinkTicketTask(request, params.id),
    },
  },
})
