import { createFileRoute } from '@tanstack/react-router'
import { handleTestBotNotify } from '#/lib/handlers/settings'

export const Route = createFileRoute('/api/settings/test-notify')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) => handleTestBotNotify(request),
    },
  },
})
