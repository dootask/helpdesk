import { createFileRoute } from '@tanstack/react-router'
import { handleListDooTaskProjects } from '#/lib/handlers/tasks'

export const Route = createFileRoute('/api/dootask/projects')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        handleListDooTaskProjects(request),
    },
  },
})
