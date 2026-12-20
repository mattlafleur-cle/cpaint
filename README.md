# Forest City CPA work board

Internal tool for tracking clients, their recurring tasks, and which bookkeeper owns each client.

- `index.html` is the whole app: plain HTML, CSS and JavaScript, no build step.
- It runs as a claude.ai artifact and stores data in that artifact's shared database (`bookkeepers`, `clients`, `tasks` collections). Opened outside claude.ai it shows a "shared storage not available" notice.

## Views
- **Assignments**: one column per active bookkeeper plus an Unassigned column. Reassign a client from its card.
- **Clients**: searchable list with bookkeeper, open tasks and next due date. Supports pasting a list of clients.
- **Tasks**: grouped by overdue, this week, later. Completing a repeating task (monthly, quarterly, annual) schedules the next one.
- **Team**: bookkeepers, roles, client capacity and current load.

Tasks with no assignee of their own follow the client's bookkeeper, so reassigning a client moves its default work too.
