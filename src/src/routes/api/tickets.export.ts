import { createFileRoute } from '@tanstack/react-router'
import { handleExportCsv } from '#/lib/handlers/tickets'

export const Route = createFileRoute('/api/tickets/export')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleExportCsv(request),
    },
  },
})
