# Changelog

Gander uses calendar versions: `v<year>.<month>` for a monthly release, `v<year>.<month>.<n>` for a fix in between. Every entry below is a `feat:` or `fix:` commit on `main`.

## Unreleased

### Fixed
- **The Tower no longer goes black up close**: flying into some rooms turned the whole view black, on and off, until you zoomed out. One pixel the lighting could not finish was enough: the glow pass spread it over the frame. Such a pixel is now cleaned before the glow.
- **One transcript scan at a time**: the cost scan reads every transcript and takes tens of seconds. Each caller used to start its own scan once the last result was a minute old, so on a machine with many sessions the scans piled up and cost figures stopped updating. Every caller now waits on the same scan.
- **Cache writes are priced by their lifetime**: a 1-hour cache write costs 2x the input rate, not the 1.25x of a 5-minute write. Gander priced every write at 1.25x, so estimated spend ran low for sessions on a 1-hour cache, which is most of them. The session, project, day, sub-agent and replay figures now read the split from the transcript. A custom price can set `cacheWrite1h`; left out, it is 2x input. Sessions with the terminal mod already showed the engine's own cost and do not change.

### Added
- **Duet and claude.ai can queue coding tasks** (off by default): a new connector tool, `gander_queue_task`, sends a goal for one of your projects to the task queue, where it runs in a new Claude Code session. Settings → App configuration → Claude connector → **Tasks from claude.ai and Claude Duet** has three choices: Off, **Ask me first** (each task waits in the 🔔 rail with **Queue it** and **Drop**, plus a desktop and Telegram alert), or **Queue them straight away**. Only known projects, at most 10 tasks an hour, and the tool can never allow a held risky command. The queue shows which tasks came from claude.ai.
- **Works with Claude Duet**: Duet reads the same claude.ai connectors you do, so with the Gander connector added it can include your coding agents in what it tells you. Three new connector tools: `gander_brief` (the last N hours: what waits on you, what failed, what finished, which sessions worked and what they cost, spend today and yesterday, and the big sessions worth picking up with what the next prompt costs), `gander_needs_you` (everything waiting on a person, oldest first, with held commands and what they would touch), and `gander_plan_share` (below). Ask Duet to "add my Gander brief to my morning brief".
- **Who used your 5-hour window**: your plan percent counts everything on your account. Usage / cost now splits it into Claude Code on this computer and everything else: Claude Duet, claude.ai chat, Claude Code on other computers. Gander learns how many dollars of local spend make one point, then counts the rest of each rise as used elsewhere. It needs the plan percent from the status line or the terminal mod.
- **Connector health**: Settings → Claude connector says when claude.ai last called Gander. When the tunnel address has changed since that call, so claude.ai and Duet still have the old one, the 🔔 rail shows **Connector address changed** with a **Copy new address** button.
- **Wait for a quiet moment**: while you are typing prompts, low-priority alerts wait. A session finished, went idle, or its context or plan is nearly full: those arrive once you have gone a minute without a new prompt, as one pop-up. Questions, permissions, held commands, runaway cost, errors and same-file edits still arrive at once. Nothing waits more than 10 minutes. Settings → App configuration → Advanced → Wait for a quiet moment sets both times or turns it off.
- **A held command says what it would touch**: the danger guard's card in the 🔔 rail, and its Telegram message, now list the folder the command runs in, each path it deletes with the number of files inside, where a push goes (remote address and branch), how many changed files a `reset --hard` or `git clean` would lose, which package a publish sends out, which processes a kill-by-name closes, and any outside address it contacts.
- **Cold cache: a countdown, and the price of waking a session**: a session idle for an hour loses its prompt cache, and the next prompt then writes the whole chat again at 20 times the price of reading it. Each session now shows when that happens. A tile gets **🔥 8m** in its last ten minutes and **🧊 cold** after, the session window has a Prompt cache bar with the minutes left, and the needs-you bell lists parked sessions about to go cold. Every mark says what the next prompt costs, as a share of your 5-hour plan window when Gander knows it (status line or terminal mod) and in dollars at API rates when it does not.
- **Cost to wake, across sessions**: Usage / cost has a new table of every session from the last week with the size of its chat, whether its cache is warm or cold, and what the next prompt costs. It shows which session to pick up and which to start fresh. Under it, the week's total: how many prompts went to a cold session and what they cost. The Ship digest carries the same total.
- **Compact before cold** (off by default): Settings → App configuration → Advanced has a switch that types `/compact` into a parked session about ten minutes before its cache expires, when its chat is over a size you set. The compact runs while the chat is still cached, so the later wake re-caches a summary and not the whole chat. It reaches only sessions the bridge hosts and, on Windows, sessions Gander started in their own window. It never sends keys by window title, and never to a session waiting on a prompt.
- **The Tower: a boiler by every hall**: its fire is the session's prompt cache. Bright while warm, a red ember in the last ten minutes, blue-grey once cold. The caption under the view says the same in words, with the price to wake.
- **Tour: ask a project a question**: the first-run tour now has a step with a project picker, a ready question and an **Ask it** button. It starts a read-only session, so a new user sees a goose work in the first minute. Nothing is sent until the button is pressed, and the step can be skipped.
- **A city round the town, not rows of boxes**: the land round the Tower's town is now built from a dozen kinds of building: domed halls with columns, clock towers with four lit faces, twin-towered halls under onion domes, round towers, mansard blocks with cupolas, factories with stacks, gasometers, and houses with wings, turrets, hip roofs and gables. Walls are dressed stone in sand, cream and ochre beside the brick; roofs are slate, terracotta, verdigris and rust tiles; domes and finials are gold. Big buildings gather near the town and in a few districts, and the ground between the camera and the town stays low. Three airships and three balloons drift round the town, outside the railway.
- **A great house for the project that does the most**: once a project outgrows one tower, it becomes one grand building at the very back of the town, on a terrace, taller and far wider than anything else. Its finished floors are the building itself: three tiers of dressed stone with a row of lit windows for every floor inside, corner turrets under domes and spires, a great clock with a gear that turns while the house is at work, a portico, wings, and stacks that smoke. The floors still in use, and the newest few finished ones, stand on top as rooms, with the lift and the pole running up the face; a clock spire rises behind them. The more it holds, the taller the stone. **Great house** in the Tower's bar switches it off to show every room. The time-lapse still shows every room.
- **The Tower is a town on a grid, seen from above**: towers stand on stone lots in streets, one street behind the other, inside streets of small houses. The first view shows the whole town. Click a tower to fly to it, click a room to fly into it, and Fit goes back to the whole town. Drag turns and tilts the view, Shift+drag (or the right button) slides the town, and the wheel zooms toward the pointer. Trains now run one way round a loop, evenly spaced, so two can never pass through each other; a canister waits at the track for the next train. From far off the small room signs are put away and only tower names show.
- **The Works has a body**: behind its painted front stands a real brick hall with a saw-tooth roof, lit windows, the three chimneys and a copper tank, so it holds up from above and from the side.
- **Landmarks that open panels**: buildings on the town square are doors into the dashboard. Town Hall opens Settings, the Bank opens Usage and cost, the Library opens Memory, the Depot opens the Task queue, and in a wider town the Watch opens Safety and the Notice Board opens the Coordination board. Clicking the Works building opens Processes. The houses round the town now stand in uneven blocks with avenues between, and the painted skyline stays on the horizon when you look down from far out.
- **What was called, by name**: the Web, Tools and Network cards now list what each room called and how often (`github: list_issues ×12`, `WebFetch`, `git push`), and keep it after the room has emptied. The day log stores the tool name or the bare command word with each call, never the address or the arguments. Calls logged before this change show a count only.
- **The Tower rebuilt as a 3D machine city**: towers on a ring around a camera that pivots from the middle; geese animated by joints that ride an elevator to their assignment and slide down a pole when they check out; one running engine per background process; packets of light in glass pipes for every outside call; orphaned processes as robots wandering the plaza; steam carts; skyline layers that drift for depth. Time-lapse, poster, fishbowl and the stream overlay all use the new view. The 3D engine (three.js) loads only when the Tower is opened.
- **The Tower reads as a steam town**: finished towers step back onto terraces behind the front ring; the glowing ring pipe is gone, and outside calls now travel by copper pipe and a steam train on an iron viaduct; the tools station is a clock tower that keeps real time and the network station is a semaphore tower; chimney smoke takes a tint from the work under it. The 'No towers yet today' card has a close button and stays closed for the day.
- **One painted style across the Tower**: the stilts, decks, roofs, terraces and ironwork now carry hand-painted timber, riveted plate, brick, stone, tin and teal-board surfaces; the ground is painted cobblestone; the code-drawn skyline blocks are replaced by a painted middle-distance row of buildings at two depths; the train, the steam carts and the stray robots are real 3D models made from painted reference pictures.
- **Modelled, moving parts in the Tower**: the goose is a 3D model whose legs walk, neck bends and head nods; the stray robots walk with their own legs and swinging arms and look about when they stop; the train rides on ten wheels that turn and the cart's wheels turn; every drive shaft and the clock tower carry trains of real toothed gears that mesh; the console, lever, test bench, speaking horn, street lamps and Works engines are 3D models; brass, copper and iron carry painted metal; the cobbles, stone and timber have relief that catches the light. A goose that dozes no longer puts its feet through the floor, and raw harness text no longer shows as a room's line.
- **🏭 The Works**: the Tower now shows background processes, as a factory beside the towers with smoking chimneys, a count and one lamp per owner group. Click it for the process cards with Kill and End session. A toolbar switch hides it.
- **Clickable sky markers**: Web, Tools and Network in the Tower open a card listing who called out today.
- **🏙 Tower view**: a third view where every project is a ramshackle tower and every agent a lit cutaway room with a goose acting out its state; a hall per session, a room per sub-agent, growing upward in birth order. Director camera, light strands for calls that leave the machine, SHIPPED banner on a `git push`, INCIDENT clock on an error, a context gauge on each hall, click a room to open the agent.
- **🎞 Time-lapse, 📸 Poster, ⛶ Fishbowl, 📡 Stream overlay**: record any day as a 10 to 30 second tall, square or wide video with names hidden and a card of the day's numbers; save the skyline as a picture; fill a second monitor (`?view=tower&kiosk=1`); a see-through page for OBS (`?view=tower&overlay=1`).
- **Day log** (`bridge/daylog.js`, `GET /api/tower`): one room per agent per day with state changes only, 21 days kept, earlier sessions rebuilt from transcripts on request.
- **🔁 Keep the bridge running**: a Settings toggle installs a keeper (Windows: a Startup-folder launcher running `keeper.js`, a one-minute check; macOS LaunchAgent; Linux systemd timer) that starts the bridge at logon and brings it back if it stops; the bridge's own console window is hidden when started that way.
- **Telegram receipts**: 👀 on your message the instant the bridge sees it, 👍 done / 🤷 could not / 😴 arrived while offline (listed once, never replayed into a random session); `/ping`; Settings shows listening state, last check, a received-from-you log with outcomes, and a 409 warning when another program polls the same bot.
- **🌐 Sources registry**: every external API, website, feed, CDN and repo each project talks to, read from its own files and merged across all projects, with the env names (never values) read beside each source, shared sources first, ⭐ own domains, up/down checks, Copy as Markdown, an opt-in daily check that pings Telegram when a host stops answering, and a `gander_sources` connector dataset.
- **The floor from anywhere**: `/status` and `/poke project` in Telegram and Slack, a Floor section with idle times and a Nudge button on the phone console, `gander_floor` + `gander_poke` on the connector, and a 💤 idle ping after N quiet minutes (reply-routable, quiet hours apply).
- **Phone console through the connector tunnel**: opt-in, token required, phone paths only; Copy link hands over the address with the token.
- **＋ New project…** in New task; README search terms; a Pages landing page.

### Fixed
- **Tower signals missed most network calls**: a command was only counted when it started with `curl`, `git push`, `gh`, `npm install` and so on. Commands that begin with `cd somewhere &&` are now counted too, and so is a `git push` at the end of a chain (the SHIPPED banner).
- **Keeper status**: the keeper's lock file lived in the temp folder; when that was cleaned, Settings said the keeper was not running while it was. The lock now sits beside the bridge and the keeper puts it back every minute.
- **Test bridges and the real floor**: the registry file now honours `AOC_REGISTRY_FILE`, which the tests already set, so a test run can no longer leave its made-up agents in the real registry.
- A call arriving through the tunnel or a reverse proxy now always counts as remote, even with remote access on.
- Telegram messages linked to `http://localhost:3131/`, useless on a phone. They now carry your own URL if set, else the phone page through the connector tunnel (token included), else the LAN phone page, else no link.
- A Telegram message aimed at a session that has since closed now gets "that session is closed" plus who is on the floor, instead of queueing forever.
- `Poke`, `status`, `help` work without the slash (phone keyboards capitalise; `/go` keeps its slash so "go ahead" stays a message).

## v2026.10 — 2026-10-14

### Added
- **Danger guard hold**: a blocked command is parked while you decide; Allow once runs it on the spot, and a late Allow tells the session to retry by itself. Hook timeout raised to 590 s; re-run `node install.js` once.
- **"Hey Gander" voice control**: wake word, a small grammar (start, queue, reply, stop, allow, deny, status, who needs me, open a panel, mute), spoken answers, push-to-talk on V. Browser speech recognition, nothing installed.
- **Claude connector**: the bridge is a read-only MCP server at `/mcp` with one tool per dataset; one-click cloudflared tunnel, fetched and kept alive by the bridge; optional fixed address through a Cloudflare named tunnel. Claude Dashboards can run live queries on Gander.
- **Datasets API**: `GET /api/datasets/<id>` as JSON or CSV, and a one-file data pack.
- **gander-feed mod**: on Claude Code 2.1.287+, in-process hooks post the engine's own cost, context fill and plan windows, so a session's figures are exact instead of estimated. Gated by CLI version with a fallback to the classic hooks.
- **What fills the context window**, diff previews on approvals, cheaper-model what-if, session fork, runbook export, prompt templates.
- Danger guard, stop-asking-me suggestions, same-file collision warnings, quiet hours, the away card, cost per queue task, agent scorecards, replay clips.
- **GPU & local models** panel with one-click Unload and Free the GPU.

### Fixed
- Sub-agent tokens and cost were counted about twice.
- The launcher was killed mid-boot and took the new bridge with it.
- GPU polling made games stutter; the driver is no longer polled.
- The connector answered a missing token with 401, which made claude.ai assume OAuth.
- Test bridges shared the real config file and switched the connector off.

## v2026.09 — 2026-09-30

### Added
- Improvement tracking: rework and tool-error rates over 60 days, error families, measured CLAUDE.md rules.
- Phone console with Allow / Deny, the Setup check that lints hooks, skills, agents and MCP servers.
- Real plan percentages in the header via the status line; warnings before context fills or a limit stops the work.
- 13 more hook events wired; session facts read from the transcript (title, mode, artifacts, files).
- Stale-CLI detection with a one-click Claude update.
- Real sub-agent task names on the floor, plus a roster of every agent ever run.
- A $4 USB-powered ambient alert lamp: firmware and build guide; single-colour LED strips.
- Advanced settings: every bridge knob in the UI, one-click bridge restart; a model pricing editor.
- OpenAI Codex sessions on the floor: native rollout reader, cost, goals.
- Agent Teams on the floor (experimental); replies delivered straight into a session's cross-session inbox.

### Fixed
- One bridge per machine (six sessions had left nine running).
- Process bots spilled out of small offices into the next room.
- A slow process scan silently emptied the server room.
- Every installer hook is verified, not a stale copy, with a manifest/installer/health parity test.

## Earlier — June to August 2026

The office floor and Mosaic views, pixel-art geese, the needs-you rail, Dispatch (bridge-hosted sessions), the coordination board, the task queue with worktrees and a test gate, Telegram and Slack alerts, the usage panel parsed from transcripts, session replay, the VS Code extension, fleet (multi-machine), and the PWA. 354 commits since 2026-06-07.
