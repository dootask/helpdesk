# Helpdesk (DooTask Plugin)

Enterprise helpdesk and ticketing center for DooTask (`>= 1.11.0`, protocol v2).

## Features
- **Internal Support Workbench**: Multi-view queue filtering (All / Assigned to Me / Unassigned / SLA Alert / My Submitted), status/priority/queue filters, responsive table & mobile cards, quick ticket creation with draft persistence.
- **Ticket Detail & Collaboration**: Status workflow, priority/queue/agent assignment, dual-track timeline (Public Replies vs. Internal Notes), canned responses, image/file attachments with 60s short download links, native `addTask` integration to escalate to DooTask tasks, and native `openUserCard`.
- **Public Self-Service Portal**: No-login submission portal at `/apps/helpdesk/portal` and live tracking page at `/apps/helpdesk/track/<trackToken>` with guest follow-ups, attachments, and 1–5 star CSAT ratings (strictly filtering out internal notes).
- **SLA Policies & Bot Alerts**: Configurable first-response and resolution SLA per priority, automated every-minute Nitro `scheduledTasks` scanner sending deduplicated bot alerts at 20% remaining (warning) and breach, plus real-time `setAppBadge` pending counts.
- **Analytics & CSV Export**: Total/open counts, first-response & resolution SLA compliance rates, average resolution time, average CSAT, queue & priority breakdowns, 7-day trend, agent workload leaderboard, and 60s short-link CSV export.
