import { createFileRoute } from '@tanstack/react-router'
import { handleUpdateSlaPolicies } from '#/lib/handlers/settings'

export const Route = createFileRoute('/api/settings/sla')({
  server: {
    handlers: {
      PUT: ({ request }: { request: Request }) => handleUpdateSlaPolicies(request),
    },
  },
})
