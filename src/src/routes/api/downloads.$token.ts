import { createFileRoute } from '@tanstack/react-router'
import { handleShortDownload } from '#/lib/handlers/uploads'

export const Route = createFileRoute('/api/downloads/$token')({
  server: {
    handlers: {
      GET: ({ params }: { params: { token: string } }) =>
        handleShortDownload(params.token),
    },
  },
})
