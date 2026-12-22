# Helpdesk (DooTask Plugin)

Enterprise helpdesk and ticketing center for DooTask (`>= 1.11.0`, protocol v2).

## Features
- **Internal Support Workbench**: Multi-view queue filtering (All / Assigned to Me / Unassigned / SLA Alert / My Submitted), status/priority/queue filters, responsive table & mobile cards, quick ticket creation with draft persistence.
- **Smart Queue Auto-Assignment (v0.2.0)**: Configure `manual`, `round_robin`, or `least_loaded` assignment strategies and dedicated agent rosters per queue. Incoming internal and public portal tickets are automatically routed, logged internally, badged, and pushed via bot DM.
- **Ticket ↔ DooTask R&D Task Linking (v0.2.0)**: Search and link existing DooTask tasks (or quick-link by ID) alongside native `addTask` creation; view live task completion, workflow stages, and assignees in the ticket drawer, and jump directly via `openTask`.
- **Ticket Detail & Collaboration**: Status workflow, priority/queue/agent assignment, dual-track timeline (Public Replies vs. Internal Notes), canned responses, image/file attachments with 60s short download links, and native `openUserCard`.
- **Public Self-Service Portal**: No-login submission portal at `/apps/helpdesk/portal` and live tracking page at `/apps/helpdesk/track/<trackToken>` with guest follow-ups, attachments, and 1–5 star CSAT ratings (strictly filtering out internal notes and task links).
- **SLA Policies & Bot Alerts**: Configurable first-response and resolution SLA per priority, automated every-minute Nitro `scheduledTasks` scanner sending deduplicated bot alerts at 20% remaining (warning) and breach, plus real-time `setAppBadge` pending counts.
- **Analytics & CSV Export**: Total/open counts, first-response & resolution SLA compliance rates, average resolution time, average CSAT, queue & priority breakdowns, 7-day trend, agent workload leaderboard, and 60s short-link CSV export.
