import { createFileRoute } from '@tanstack/react-router'
import { handleServeUpload } from '#/lib/handlers/uploads'

export const Route = createFileRoute('/api/uploads/$id')({
  server: {
    handlers: {
      GET: ({ request, params }: { request: Request; params: { id: string } }) =>
        handleServeUpload(request, params.id),
    },
  },
})
