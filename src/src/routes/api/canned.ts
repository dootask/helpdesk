import { createFileRoute } from '@tanstack/react-router'
import { handleCreateCanned } from '#/lib/handlers/settings'

export const Route = createFileRoute('/api/canned')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleCreateCanned(request),
    },
  },
})
