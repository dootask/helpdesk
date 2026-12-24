# 0.3.0

- Added duplicate ticket merging (`POST /api/tickets/:id/merge`): atomically closes duplicate tickets, records a public notice without exposing primary ticket secrets, appends an internal summary note to the primary ticket, and displays clickable merge links in the ticket detail drawer.
- Added FAQ knowledge base & portal deflection: manage published/draft FAQs in Settings with helpful/usage analytics, automatically suggest up to 3 relevant public FAQs on `/apps/helpdesk/portal` as visitors type (zero-clutter when unmatched) with "Solved, no need to submit" deflection tracking, and one-click FAQ citation inside agent reply composer.
- Idempotent SQLite migration preserving all existing v0.1.0/v0.2.0 tickets, queues, SLA policies, and task links.
