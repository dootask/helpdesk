import { createFileRoute } from '@tanstack/react-router'
import { handleDeleteCanned, handleUpdateCanned } from '#/lib/handlers/settings'

export const Route = createFileRoute('/api/canned/$id')({
  server: {
    handlers: {
      PATCH: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleUpdateCanned(request, params.id),
      DELETE: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleDeleteCanned(request, params.id),
    },
  },
})
