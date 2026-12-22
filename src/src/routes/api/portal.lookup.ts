import { createFileRoute } from '@tanstack/react-router'
import { handleTrackLookup } from '#/lib/handlers/portal'

export const Route = createFileRoute('/api/portal/lookup')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleTrackLookup(request),
    },
  },
})
