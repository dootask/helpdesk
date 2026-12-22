import { createFileRoute } from '@tanstack/react-router'
import { handleResolveUsers } from '#/lib/handlers/tasks'

export const Route = createFileRoute('/api/users/resolve')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleResolveUsers(request),
    },
  },
})
