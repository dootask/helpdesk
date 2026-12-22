import { createFileRoute } from '@tanstack/react-router'
import { handlePublicUpload } from '#/lib/handlers/portal'

export const Route = createFileRoute('/api/portal/upload')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handlePublicUpload(request),
    },
  },
})
