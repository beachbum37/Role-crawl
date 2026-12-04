# Relay

A local daily work assistant for actuarial work: a **Today view** that merges your own task list with the monthly cycle by business day, plus an **Ask Relay** console that answers questions using everything in your actuarial Claude sessions.

It runs on your own machine and needs no paid service beyond the Claude subscription you already have:

| Piece | What it uses | Cost |
|---|---|---|
| Console and journal drafts | Your local `claude` CLI (Claude Code), logged in with your subscription | none extra |
| Storage | SQLite, built into Node (`data/relay.db`) | free |
| Server | Node's built-in `http`, bound to `localhost` only | free |
| Config | YAML files in `config/` | free |

The only npm dependency is `yaml`. Relay never reads or reuses Claude's login tokens; it starts the official CLI.

![Relay Today view](docs/relay-today.png)

## Run it

You need Node 22.13 or newer and Claude Code installed and logged in (run `claude` once).

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:4317.

```bash
npm test
```

## What's in this build (Phase 1 of the feature list, no email)

Built on the four core objects: **People, Commitments, Routines, Permissions**. Role-specific content (the actuarial cycle, projects, rules) lives in `config/`, not in code.

- **Today view.** Ranks work with the merge rule: routines that are overdue, due now or inside their lead window come first. Then your commitments, with those under this week's priorities first (in priority order) and the rest in your order (▲▼ to reorder). Then later routines. Done items drop out. Business days skip weekends and observed US federal holidays. The page refreshes itself, so the ranking moves with the business day.
- **Weekly priorities.** Each new week, Relay asks you to confirm up to five priorities, pre-filled with last week's. Commitments under a priority's project rank first.
- **#1 Approval check and action log.** Every outward action (send, share, schedule) is held in **Approvals** until you approve, edit or reject it. Each person's trust group decides what is allowed (`config/permissions.yaml`): regulators and reinsurers are draft-only, and anyone without a group is draft-only too. Phase 1 has no email connector, so an approved action is handed back to you (Copy, or Open in mail app, then I sent it). The **Action log** records who, what, when, and which permission applied.
- **#2 People cards.** **Guess from sessions** reads your sessions and guesses each person's role, relationship, trust group and style. The setup game asks you to tap **Nailed it / Close / Not quite** for each card and shows how well Relay knew you. Commitments that name a person link to their card, and the trust group feeds #1. Phase 2 fills in the rest from Outlook.
- **Org chart.** Shown right after the card game for you to confirm. Relay guesses reporting lines along with the cards. You fix any line with a "Reports to" picker (loops are refused), put regulators, reinsurers and vendors under *Outside Aspire*, and click Confirm. People above you get a suggested trust group of Executive, and people below you My team. Changing a line asks for confirmation again. Reporting lines feed the console's memory and the `relay_people` tool.
- **#3 Routines engine.** Cadences: monthly business day, quarter close, and weekly. "Before a meeting" needs the calendar (Phase 2). Each routine has its own lead window (BI ultimate: 4). Type a routine in plain words ("every quarter close, rerun the forecast"), check the preview, then add it. **Automate** on an idea turns it into the routine or commitment the idea describes. Routines marked `runs_as` show in **Projects at review**, and `manual_only` ones show as never automated.
- **Chat sessions.** Read from `~/.claude/projects`, **actuarial sessions only**, each filed under a project by keyword. claude.ai threads come from `config/sessions-manual.yaml`. **Continue this thread** resumes a Claude Code session in the console.
- **Ask Relay (console).** Runs `claude -p` with a memory digest (`data/memory.md`): standing rules, today's ranking, priorities, people, waiting drafts, journal, and a summary of every actuarial session with the path to its full transcript. Claude can read files (`Read, Glob, Grep`) and use Relay's tools to queue drafts and add commitments. **It cannot send.** **See what it remembers** shows the digest.
- **Journal.** Your own entries, plus **Draft from sessions**. Drafted entries are marked **Auto-generated**.

### Relay MCP server

`mcp.js` is a small stdio MCP server over the same SQLite store. Tools: `relay_today`, `relay_people`, `relay_queue_draft`, `relay_add_commitment` and `relay_action_log`. The console uses it automatically. To give another MCP-capable tool (Claude Desktop, for example) the same memory, register:

```json
{ "mcpServers": { "relay": { "command": "node", "args": ["/path/to/Role-crawl/mcp.js"] } } }
```

Drafts queued from any tool still land in Approvals under the same permissions.

Not built yet (Phase 2 and later): Outlook connector, role crawl and drafting in your voice, meeting briefs, promises owed, CC take-over, audio brief, phone approvals, Otter recaps, Salesforce.

## Configure

Edits to `config/*.yaml` apply on the next page load.

| File | Controls |
|---|---|
| `permissions.yaml` | trust groups and what Relay may do for each: approve / draft_only / never |
| `relay.yaml` | your name and company, port, CLI command and model, console folder and tools, session include/exclude, standing rules |
| `projects.yaml` | projects, colours, keywords that file a session under each, and the actuarial gate keywords |
| `routines.yaml` | routines: monthly / quarterly / weekly cadence, lead window, `runs_as`, `manual_only` |
| `holidays.yaml` | US federal on/off, federal days Aspire works (`skip`), extra company days off |
| `tasks.yaml` | seed task list (first run only; afterwards add tasks in the app) |
| `ideas.yaml` | automation idea pool; `creates` says what Automate makes |
| `sessions-manual.yaml` | claude.ai threads to show and remember |

**Which sessions count as actuarial.** A session is kept if its title or first prompts match a project keyword or an `actuarial_keywords` entry. A short ALL-CAPS keyword such as `BI` or `PD` matches case-sensitively, and multi-word keywords outweigh single words, so "BI ultimate" files under Monthly cycle, not BI/PD. If a session is wrongly in or out, use `sessions.include_ids`, `exclude_ids`, `include_paths` or `exclude_paths` in `relay.yaml`. Relay's own background runs (journal drafts) are always left out.

**Console folder.** Set `console.cwd` in `relay.yaml` to your local analysis folder so Claude can read your files there. Keep it away from production systems.

## Layout

```
server.js            HTTP server + API (localhost only; POSTs need an X-Relay header)
mcp.js               stdio MCP server over the same store
lib/relay.js         core rules shared by both: today, approvals, people, routines, priorities
lib/permissions.js   trust-group permission check
lib/routines.js      routine cadences and status
lib/bizdays.js       holidays + business-day math
lib/ranking.js       the merge rule
lib/sessions.js      reads ~/.claude session files, actuarial filter, project classifier
lib/memory.js        builds the memory digest for the console
lib/claude.js        runs the claude CLI and parses stream-json
lib/db.js            SQLite schema and queries (people, commitments, routines, actions, log, ...)
public/              the Today view (vanilla JS)
config/              editable YAML
data/                relay.db and memory.md (git-ignored)
```

## Next steps

1. Phase 2: the Outlook connector (read-only first; sending only through Approvals), then the role crawl to pre-fill People cards and your voice by audience.
2. Meeting briefs, promises owed, and Otter recaps through email.
3. Phone approvals, using the same Approvals queue.
