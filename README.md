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

## Run it (Windows)

You need Node 22.13 or newer, Git, and Claude Code installed and signed in (run `claude` once). Open **PowerShell**:

```bash
git clone -b claude/jolly-cori-47nps5 https://github.com/beachbum37/Role-crawl.git Relay
```

```bash
cd Relay
```

```bash
npm install
```

Then check the setup. This checks Node, Claude Code and your sessions, reads your recent Outlook mail (read-only) and lists which messages *would* become tasks, without saving anything:

```bash
npm run check
```

When the preview looks right, set `enabled: true` in `config/mail.yaml` and start Relay:

```bash
npm start
```

Then open http://localhost:4317. Leave the PowerShell window open while you use Relay; press Ctrl+C to stop it.

**Outlook notes**
- Use **classic Outlook**, open and signed in. If the "New Outlook" switch at the top right of Outlook is on, turn it off. The new Outlook app can't be read by other programs; see *Mail becomes tasks* below for the folder option.
- The first time, Outlook may ask whether to allow a program to access it. Choose **Allow** (your IT setup decides whether it asks).
- Relay reads the last 3 days of your Inbox (`lookback_days`). On the first run that mail can become tasks too.

**If something doesn't work:** the page shows a red message with the error, and every error is also written in the Relay window and in `data\\relay.log`. Send that text along when reporting a problem.

To run the tests:

```bash
npm test
```

## Relay on your phone

Relay can serve a phone version of itself at `/m`: this week's top three priorities as step-by-step sequences (**Projects**), or every open task grouped by kind of work (**Work Type**), with **Ask Relay** and the **Journal** at the bottom. Your PC does the work, so it must be on with Relay running. The phone reaches it over the Wi-Fi you're both on. Nothing goes through a cloud service, and Relay is never put on the public internet.

1. Put your phone on the same Wi-Fi as the PC. A guest network usually won't work, because guest networks are kept apart from company PCs.
2. Phone access is on in `config/relay.yaml` (`phone:` › `enabled: true`, `allow: lan`). Start or restart Relay. If Windows asks whether Node.js may use networks, choose **Allow**.
3. On the PC, click **Phone** at the top right of Relay, then **Show a pairing code**. It lists the address to open on the phone, such as `http://192.168.1.23:4317/m`.
4. On the phone, open that address and type the six-digit code. The code works once and lasts 15 minutes. To make Relay an app, choose Share › **Add to Home Screen** (iPhone) or ⋮ › **Add to Home screen** (Android).

**Phone won't connect** (the page never loads):
- **Windows Firewall.** If you clicked Cancel on the firewall question, or IT manages your firewall, incoming connections to Relay are blocked. On a managed work PC, allowing them may need IT; there's nothing Relay can do around that.
- **Network type.** Windows blocks more on a network marked *Public*. Settings › Network & internet › Wi-Fi › your network › *Private network* allows it (this may also be locked by IT).
- **Different networks.** Many office networks keep phones and PCs on separate Wi-Fi, or stop devices from seeing each other. Then same-Wi-Fi can't work there. It usually does at home.
- **The address changed.** The PC can get a new address when it rejoins Wi-Fi. Open **Phone** on the PC again for the new one. A new address means pairing the phone again, and re-adding it to the home screen.

How it stays private:
- Relay answers only devices on the same private network as the PC (or on Tailscale), opened by IP address or a name you list in `phone.hosts`. Each phone needs a pairing cookie, and five wrong codes cancel the code. **Phone › Sign out all phones** on the PC revokes every paired phone. Pairing and sign-outs are written to the Action log.
- Traffic on the Wi-Fi isn't encrypted, so others on the same network could see what Relay shows the phone. Use it on networks you trust. `allow: tailscale` (with [Tailscale](https://tailscale.com/download) on both devices) encrypts it and works away from the office, if IT allows Tailscale.

On the phone:
- **Weekly priorities.** The first time you open Relay in a new week, on the phone or on the PC, it asks for your top three, pre-filled with last week's. You can choose a colour for each one this week. The colour also follows the project in Work Type.
- **Projects** shows each priority's next task in a card, with its work type and the project's latest AI sessions: claude.ai chats open in Claude, and Claude Code sessions continue in Ask Relay. Ticking a card's checkbox moves the next step up.
- **Work Type** lists the kinds of work. Tap one to see its open tasks, coloured by this week's priorities (grey is outside the top three). Routines that an agent runs (`runs_as`) wait under **Projects at Review**.

## What's in this build

Built on the four core objects: **People, Commitments, Routines, Permissions**. Role-specific content (the actuarial cycle, projects, rules) lives in `config/`, not in code.

- **Today view.** Ranks work with the merge rule: routines that are overdue, due now or inside their lead window come first. Then your commitments, with those under this week's priorities first (in priority order) and the rest in your order. ▲▼ move a task within its box; tasks under a priority stay above the rest. Then later routines. Done items drop out. Business days skip weekends and observed US federal holidays. The page refreshes itself, so the ranking moves with the business day.
- **Checked tasks to Claude memory.** Checked tasks stay in their boxes for the rest of the week. **Copy checked tasks for Claude memory**, under the task boxes, copies them as one list of facts to paste into a Claude chat or the memory import skill. On Monday, copied ones leave the list, scheduled jobs included (a monthly job checked on day 3 doesn't wait for month end); ones you never copied stay, marked *last week, not copied yet*, until you copy them. **Copy week for Claude memory** in the Journal copies them too.
- **Journal to Claude memory.** Saving a journal entry also adds one that lists the tasks you checked off since the last save ("Checked off: …"). **Copy week for Claude memory**, at the bottom of the Journal, copies the last 7 days as one list of facts, for a Claude chat or the memory import skill. Copied entries leave the Journal list the next morning; **Show earlier entries** brings them back, and Ask Relay's memory keeps them.
- **Weekly priorities.** Each new week, Relay asks you to confirm up to five priorities, pre-filled with last week's. They fill the big boxes at the top right, with how many open tasks fall under each; **Change** edits them. Commitments under a priority's project rank first.
- **Projects.** Listed at the top left. **Edit** adds, renames, recolours, reorders or removes projects and sets the keywords that file sessions and mail under each. A project's name counts as a keyword, and so does each distinctive word in it (at half weight; common words like "monthly" or "market" don't count). To file a session yourself, pick its project from the menu on its card (choosing **Sort by keywords** undoes that). Other catches the rest; it is in every menu but not in the header. Tasks follow a renamed project; a removed project's tasks move to Other. Your edits are kept in Relay's data, so they override `config/projects.yaml` and `git pull` never clashes with them.
- **#1 Approval check and action log.** Every outward action (send, share, schedule) is held in **Approvals** until you approve, edit or reject it. Each person's trust group decides what is allowed (`config/permissions.yaml`): regulators and reinsurers are draft-only, and anyone without a group is draft-only too. Phase 1 has no email connector, so an approved action is handed back to you (Copy, or Open in mail app, then I sent it). The **Action log** records who, what, when, and which permission applied.
- **#2 People cards.** **Guess from sessions** reads your sessions and guesses each person's role, relationship, trust group and style. The setup game asks you to tap **Nailed it / Close / Not quite** for each card and shows how well Relay knew you. Commitments that name a person link to their card, and the trust group feeds #1. Phase 2 fills in the rest from Outlook.
- **Org chart (the People section).** Sits beside Approvals. Once confirmed it shows just your Executive group and a row to add someone; **Modify org chart** opens the full lists, and clicking any name shows that person's details (trust group, trusted flag, open items, Ask about them, Remove). One list per department, plus *Outside Aspire*. Each line is just a name, with an optional title. **Order is the reporting sequence:** higher in a list reports higher. Drag people to reorder or move them between lists (keyboard: Alt+Up/Down to reorder, Alt+Left/Right to change list), rename a department in place, or add one. Relay places people you haven't arranged by their titles (`config/org.yaml`). Each person gets a **direction** relative to you: anyone above you in your own list is *upward* and anyone below is *downward*. In other departments, only a clearly more senior title is *upward*; everyone else is a *peer*. Outside lists are *external*, and people Relay can't place are *unknown*, treated as upward. Permissions take the stricter of the trust group's rule and the direction rule, so messages upward always need your OK. Direction also sets how the console writes to someone (upward: lead with the answer, one screen, no hedging) and suggests a trust group on the People card. Any change asks for confirmation again.
- **#3 Routines engine.** Cadences: monthly business day, quarter close, and weekly. "Before a meeting" needs the calendar (Phase 2). Each routine has its own lead window (BI ultimate: 4). Type a routine in plain words ("every quarter close, rerun the forecast"), check the preview, then add it. **Automate** on an idea turns it into the routine or commitment the idea describes. Routines marked `runs_as` show in **Projects at review**, and `manual_only` ones show as never automated.
- **Chat sessions.** Read from `~/.claude/projects`, plus claude.ai chats you import or paste (and any you list by hand in `config/sessions-manual.yaml`). Each card has a **Job-relevant** checkbox: Relay pre-checks actuarial sessions by keyword, and you can check or uncheck any of them. Unchecked sessions sit in a collapsed list. Only checked sessions feed Ask Relay's memory, journal drafts and the people guesser. Clicking a session opens it in **Ask Relay** (Claude Code sessions resume where they left off). **Copy resume command** gives you `claude --resume …` for a terminal, and claude.ai threads with a `url:` get **Open in Claude**.
- **claude.ai chats.** Relay reads Claude Code sessions straight from your PC, but claude.ai chats live online. To bring them in, download your data export from claude.ai (Settings → Privacy → Export data; you get an email with a .zip), then click **Import claude.ai chats** under the session list and pick that .zip. Every chat comes in with its real title. Actuarial ones are checked, the rest wait under *unchecked*, and **Open in Claude** links back to the chat. Ask Relay can read the full chats. Re-import now and then to pick up new ones. Relay never signs in to claude.ai. The same button reads exports from other AI chat apps (see below). Use the search box above the list to find any session by name.
- **ChatGPT, Copilot and Gemini chats.** None of these apps lets an outside app read your chat history, and Relay never signs in for you or borrows a sign-in. So, as with claude.ai, you bring each one in from its own data export with **Import chats** (Relay tells the apps apart by what the file holds):
  - **ChatGPT:** Settings → Data controls → Export data. You get an email with a .zip; pick it. Chats keep their titles and **Open in ChatGPT** links back.
  - **Microsoft Copilot (personal Microsoft account):** account.microsoft.com → Privacy → Copilot → Export all activity history. Pick the .csv. A work Microsoft 365 Copilot account has no export of its own; paste instead.
  - **Gemini:** takeout.google.com → deselect all → My Activity → Gemini Apps, with the format set to JSON. Pick the .zip. Google's export is an activity log without chat ids, so prompts within 30 minutes of each other make one chat, titled by its first prompt.
  - **Paste instead:** **Paste from an AI chat app** has a *From* menu (claude.ai, ChatGPT, Copilot, Gemini). Ask the app for a list of your recent chats (the grey prompt button copies a prompt that works in any of them) and paste its answer. Each app keeps its own pasted notes.
  Each card shows which app a chat came from. Search for *ChatGPT*, *Copilot* or *Gemini* to list one app's chats. Files are kept in `data/other-ai/`.
- **Paste from claude.ai (the simple route).** If the export won't download, click **Paste from claude.ai** and paste in text copied from claude.ai: your memory (Settings › Your Claude › Your memory › Manage, or ask Claude to write out what it remembers about you), or a list of chats. **Copy a prompt for claude.ai** gives you a prompt that asks Claude to list your past chats with links; paste its answer back. Relay saves the text as a plain file (`data/claude-ai/notes.md`). Each conversation in it becomes a checked session: a line with a claude.ai chat link, a `Title:` line, or, under a heading such as *Conversations* or *Work sessions*, a `###` sub-heading, a **bold** title, or a list item `Title — summary`, with the text below it as its summary. Ask Relay reads the rest (your memory) as background. Pick a `.md` or `.txt` file with the Import button to load it into the same box.
- **Mail becomes tasks** (`config/mail.yaml`, off until you set `enabled: true`). Relay reads recent mail and adds a task to the top of your list when a message comes from someone **above you in your org chart** (or with a clearly more senior job title in Outlook) or from someone on your **clients** list (by company domain, address or name). The task title is the ask pulled from the message (for example "Isaac: Can you send me the severity update by Friday?"), and a line under it says why it's there. Guardrails:
  - **One task per thread.** A reply updates the task instead of adding another, and reopens it if you had already ticked it off.
  - **Skipped:** newsletters and mailing lists, automated senders, out-of-office and calendar replies, mail you sent, and mail where you're only CC'd and not named in the text.
  - **"Not a priority"** removes the task and stops tasks from that sender. Undo it from the mail bar.

  Sources: `outlook` reads classic Outlook for Windows through Outlook itself (`scripts/outlook-mail.ps1`), so there's no sign-in, cloud app or admin setup. The new Outlook app can't be read this way. `folder` reads `.eml` files you drag into a folder. Either way, **mail is read-only**: Relay never sends, moves, deletes, flags or marks a message as read. Relay checks every `check_every_minutes` while it's open, or when you click **Check mail**.
- **Meetings** (`config/meetings.yaml`, off until you set `enabled: true`). After a meeting ends, Relay takes its title, time and attendees from your classic Outlook calendar (`scripts/outlook-calendar.ps1`, read-only), then asks Otter for the transcript through your Claude login and its Otter.ai connector. Each meeting gets a card at the top of the right-hand column, above Projects at review:
  - **A 2-sentence summary** and the project it belongs to.
  - **Primary speaker:** filled in from Otter (whoever talked most) and linked to that person's People card. Change it from the dropdown; Relay keeps your choice.
  - **Action items, each with an owner.** Yours become tasks in your list. Other people's appear on their People card under **Owes from meetings**. Change an owner from the dropdown: moving an item to **You** adds a task, and moving it away removes the task.
  - **Skipped:** all-day events, cancelled or declined meetings, meetings with fewer than `min_attendees`, and titles with a `skip_subjects` word (focus time, lunch, hold, OOO...).
  - **Into Claude memory.** Each summary is also filed with the Journal behind the scenes (title, project, who led it, the two sentences and the action items with owners). It isn't listed in the Journal, but **Copy week for Claude memory** includes it and Ask Relay knows it. Turn off with `journal: false`.
  - **Recordings not on your calendar.** Relay also lists your Otter recordings (at most hourly, and on every **Check meetings**). One that lines up in time with an Outlook entry belongs to that entry. One that doesn't is kept as a work meeting, tagged **Not on calendar**, when its title or Otter's gist names a project, an actuarial keyword or a `work_keywords` entry. The rest sit under **looked personal** at the bottom of the card, never read further, with **Add as work** to take one in. Turn off with `unscheduled: false`.
  - If Otter has no transcript yet, the card says **Waiting** and Relay tries again on later checks for `wait_hours`, then offers **Look again**. Hide a card with ×.

  - **Meeting prep.** Each group meeting (3 or more people counting you, so not one-on-ones) starting in the next week gets a Communication task at the top of your list: **Prep for <title>**, with the meeting time and head count. Its **Ask Relay to prep** link opens a new Ask Relay conversation that searches what Relay remembers (sessions, journal, earlier meetings, mail and open tasks) using the meeting title as keywords, and asks where things stand, what was decided, who owes what, and what to raise. If the meeting moves, the task follows it. If the meeting is cancelled, declined or over, an unticked prep task goes away. Meetings whose title has a `prep_skip_subjects` phrase (`team sync` to start) get no prep task but still get a summary card. Set `prep_days`, or `prep: false` to turn it off.

  Setup: in claude.ai, go to Settings, Connectors and connect **Otter.ai** (the same login the `claude` CLI uses). Then run `npm run check`: it lists the meetings Relay would take and confirms the Otter connector is visible to `claude`. If the connector shows under a different name, set `otter_server` to it. Relay only reads the calendar and Otter. It never creates, changes or answers a meeting.
- **Ask Relay (console).** Type in the bar along the bottom of the page; the conversation opens in a side panel (also from **Conversation**, or from any session). Runs `claude -p` with a memory digest (`data/memory.md`): standing rules, today's ranking, priorities, people, waiting drafts, journal, and a summary of every actuarial session with the path to its full transcript. What else it may do is set by `console.access` (below). It can always use Relay's tools to queue drafts and add commitments. **It cannot send.** **See what it remembers** shows the digest.
- **Journal.** Your own entries, plus **Draft from sessions**. Drafted entries are marked **Auto-generated**.

### Relay MCP server

`mcp.js` is a small stdio MCP server over the same SQLite store. Tools: `relay_today`, `relay_people`, `relay_queue_draft`, `relay_add_commitment` and `relay_action_log`. The console uses it automatically. To give another MCP-capable tool (Claude Desktop, for example) the same memory, register:

```json
{ "mcpServers": { "relay": { "command": "node", "args": ["/path/to/Role-crawl/mcp.js"] } } }
```

Drafts queued from any tool still land in Approvals under the same permissions.

Not built yet (Phase 2 and later): Outlook connector, role crawl and drafting in your voice, meeting briefs, promises owed, CC take-over, audio brief, phone approvals, Salesforce.

## Configure

Edits to `config/*.yaml` apply on the next page load.

| File | Controls |
|---|---|
| `org.yaml` | title → seniority levels, direction rules (upward always needs approval), how to write in each direction |
| `permissions.yaml` | trust groups and what Relay may do for each: approve / draft_only / never |
| `mail.yaml` | mail to tasks: on/off, source (Outlook or a folder), clients list, skip rules |
| `relay.yaml` | your name and company, port, CLI command and model, console folder and tools, session include/exclude, standing rules |
| `projects.yaml` | projects, colours, keywords that file a session under each, and the actuarial gate keywords |
| `routines.yaml` | routines: monthly / quarterly / weekly cadence, lead window, `runs_as`, `manual_only` |
| `holidays.yaml` | US federal on/off, federal days Aspire works (`skip`), extra company days off |
| `tasks.yaml` | seed task list (first run only; afterwards add tasks in the app) |
| `ideas.yaml` | automation idea pool; `creates` says what Automate makes |
| `sessions-manual.yaml` | claude.ai threads to show and remember |

**Which sessions count as actuarial.** A session is kept if its title or first prompts match a project keyword or an `actuarial_keywords` entry. A short ALL-CAPS keyword such as `BI` or `PD` matches case-sensitively, and multi-word keywords outweigh single words, so "BI ultimate" files under Monthly cycle, not BI/PD. If a session is wrongly in or out, use `sessions.include_ids`, `exclude_ids`, `include_paths` or `exclude_paths` in `relay.yaml`. Relay's own background runs (journal drafts) are always left out.

**Console folder.** Set `console.cwd` in `relay.yaml` to your local analysis folder so Claude can read your files there. Keep it away from production systems.

**What Ask Relay may do** (`console.access`):

| Setting | Allows |
|---|---|
| `read_only` (default) | read files and your sessions |
| `files` | also create and edit files, but only inside `console.work_folder` (the CLI blocks edits anywhere else) |
| `files_and_web` | also read web pages and search the web |

Shell commands stay off in every mode, and nothing is sent to anyone without Approvals. Relay refuses a `work_folder` that is your whole home folder or a drive root. Clicking through websites (logins, forms) would need a browser MCP server; that isn't included.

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
public/              the Today view (vanilla JS); m.html, m.js, m.css are the phone page
lib/phone.js         phone access (same-network/Tailscale check, pairing) and the phone's view
lib/meetings.js      calendar filter, Otter prompt and answer parsing for meeting cards
scripts/             Outlook readers (outlook-mail.ps1, outlook-calendar.ps1) and npm run check
config/              editable YAML
data/                relay.db and memory.md (git-ignored)
```

## Next steps

1. Outlook drafts (a Draft reply button on mail tasks; saving drafts into Outlook only with your OK), then the role crawl to pre-fill People cards and your voice by audience.
2. Meeting briefs, promises owed, and Otter recaps through email.
3. Phone approvals, using the same Approvals queue.
