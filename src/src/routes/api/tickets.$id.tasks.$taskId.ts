import { createFileRoute } from '@tanstack/react-router'
import { handleUnlinkTicketTask } from '#/lib/handlers/tasks'

export const Route = createFileRoute('/api/tickets/$id/tasks/$taskId')({
  server: {
    handlers: {
      DELETE: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string; taskId: string }
      }) => handleUnlinkTicketTask(request, params.id, params.taskId),
    },
  },
})
