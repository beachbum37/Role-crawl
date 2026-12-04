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

## What's in this build (Phase 1, no email)

- **Today view.** Merges the lists by the handoff rule: overdue, due-now and lead-window routines first; then your tasks in your order; then later routines. Done items drop out. Business days skip weekends and observed US federal holidays. The page refreshes itself every 5 minutes and at midnight, so the ranking moves with the business day without a manual reload.
- **Chat sessions.** Read from `~/.claude/projects` (Claude Code history). **Only actuarial sessions are kept.** Each one is filed under a project by keyword (see below). claude.ai threads, which don't exist on disk, are listed in `config/sessions-manual.yaml`. Click **Continue this thread** to resume a Claude Code session in the console, or **Ask about this** for a claude.ai one.
- **Ask Relay (console).** Each turn runs `claude -p` with a memory digest (`data/memory.md`) appended to the system prompt. The digest holds the standing rules, today's ranking, the journal, and a summary of every actuarial session with the path to its full transcript, so Claude can open the full history when the summary isn't enough. Tools are read-only (`Read, Glob, Grep`). **See what it remembers** shows the digest.
- **Journal.** Your own entries, plus **Draft from sessions**, which asks the CLI for one entry per recently moved session. Drafted entries are marked **Auto-generated**.
- **Automation ideas.** Two a day from `config/ideas.yaml`. Automate adds an idea to the backlog table and takes it out of the pool.
- **Projects at review.** A static placeholder until agent output is routed there. BI ultimate never appears there.

Not in this build: approvals and the action log, People cards, the routines-from-plain-language editor, email, and Outlook.

## Configure

Edits to `config/*.yaml` apply on the next page load.

| File | Controls |
|---|---|
| `relay.yaml` | port, CLI command and model, console folder and tools, session include/exclude, standing rules |
| `projects.yaml` | projects, colours, keywords that file a session under each, and the actuarial gate keywords |
| `routines.yaml` | monthly schedule by business day: start/end day, lead window, quarterly months |
| `holidays.yaml` | US federal on/off, federal days Aspire works (`skip`), extra company days off |
| `tasks.yaml` | seed task list (first run only; afterwards add tasks in the app) |
| `ideas.yaml` | automation idea pool |
| `sessions-manual.yaml` | claude.ai threads to show and remember |

**Which sessions count as actuarial.** A session is kept if its title or first prompts match a project keyword or an `actuarial_keywords` entry. A short ALL-CAPS keyword such as `BI` or `PD` matches case-sensitively, and multi-word keywords outweigh single words, so "BI ultimate" files under Monthly cycle, not BI/PD. If a session is wrongly in or out, use `sessions.include_ids`, `exclude_ids`, `include_paths` or `exclude_paths` in `relay.yaml`. Relay's own background runs (journal drafts) are always left out.

**Console folder.** Set `console.cwd` in `relay.yaml` to your local analysis folder so Claude can read your files there. Keep it away from production systems.

## Layout

```
server.js            HTTP server + API (localhost only; POSTs need an X-Relay header)
lib/bizdays.js       holidays + business-day math
lib/ranking.js       the merge rule
lib/sessions.js      reads ~/.claude session files, actuarial filter, project classifier
lib/memory.js        builds the memory digest for the console
lib/claude.js        runs the claude CLI and parses stream-json
lib/db.js            SQLite schema and queries
public/              the Today view (vanilla JS)
config/              editable YAML
data/                relay.db and memory.md (git-ignored)
```

## Next steps (from the handoff, not built yet)

1. Approvals queue and action log, before anything can send.
2. An MCP server over `relay.db`, so other AI tools read the same tasks, journal and memory.
3. People cards seeded from names in your sessions.
4. Phase 2: the Outlook connector.
