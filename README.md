# LabPalace

**MLOps for your AI agents.** Every experiment and decision Claude, ChatGPT and Gemini make, logged on a timeline you can explore and present.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/timeline-dark.png">
  <img src="docs/timeline.png" alt="A timeline drawn as hills at sunset. Each ridge is a project, and a small white palace stands wherever an agent worked on it. The dates run along the bottom.">
</picture>

It all stays on your computer, in one SQLite file. There is no account, and nothing to install besides Python 3.9 or newer.

## Try it

From this folder:

```bash
pip install .
labpalace demo       # look around with sample data
labpalace            # read your own sessions and open your timeline
labpalace connect    # record new sessions as they happen
```

`labpalace` reads the transcripts your agents already keep on this computer, so your timeline opens with whatever history is there.

`labpalace connect` adds a plugin to every agent it finds. Agents can then log decisions and experiments in their own words, look up old ones, and start each session knowing what the project has already settled. Add `--dry-run` to see what it would do, or `--remove` to undo it. Run it again after upgrading LabPalace.

| Agent | What is read | After connecting |
|---|---|---|
| Claude | Claude Code | Start a new session |
| ChatGPT | Codex, in the ChatGPT app or a terminal | Allow LabPalace under Settings > Hooks, or type `/hooks` in a terminal |
| Gemini | Antigravity, and older Gemini CLI sessions | Restart Antigravity, and approve the plugin if it asks |

Chats on the claude.ai, chatgpt.com and gemini.google.com websites leave no transcript on your computer, so they cannot be recorded.

## Explore the timeline

Time runs from left to right. Each ridge of hills is a project, and a palace stands on it wherever an agent worked. The shape and colour of its window say which agent it was. The stronger the colour, the more was decided there, and a balcony means experiments were run.

- **Click a date** to zoom in to that month, week, day or hour. Your browser's Back button zooms out again.
- **Click a palace** to walk up to that session, then its title to open the full record.
- **Zoom** with the + and − buttons or keys, by pinching, or with Command or Ctrl and the scroll wheel. Drag to move.
- **Hide projects** under *Projects*. Below the hills is the same stretch of time in words.

Up close, the walls open. An open door is what was chosen, and the shut doors beside it are what was turned down. A framed curve is an experiment, and each floor tile is one tool call.

![One day up close: a hall with an open door for each decision, shut doors for the rejected options, and a framed curve for each experiment.](docs/day.png)

## Show it in a meeting

Open a day or a week and press **Present**. There are no slides to make.

![An update on one project: its best result against the one before, each experiment as a dot on one scale, and the decision with what was turned down and why.](docs/update.png)

It opens with one line for each project: its best result and its main decision. Then each project gets a screen of its own, and the last screen lists what is still running, what failed or diverged, and which decisions turned out mixed.

- **Next**: click, Space or →. **Back**: ←. **Full screen**: F. **End**: Esc.
- **Leave something out**: point at it and press *Leave out*, or hide the whole project under *Projects*. It stays out until you put it back.
- Your prompts and session titles are never shown.

## What it keeps

**Decisions**: the question, what was chosen, what was turned down, why, the experiments behind it, and how it turned out. They come from four places:

- the agent logs one
- you pick an answer when the agent asks
- you approve a plan
- the agent says so in passing: "I'll use Huber loss instead of MSE because..."

**Experiments**: settings, metrics, curves, what was expected and what it showed. Your code can log them, the agent can log them, or they are read from the output of the commands the agent runs.

**The path between them**: every prompt, reply and tool call, so you can follow a result back to the question that started it.

Items marked "noticed" were found by plain text rules, with no model involved. The rules miss some things and sometimes get one wrong. You can filter those items out on the Decisions page.

## Log from your own code

```python
import labpalace as lab

run = lab.init("vit-b frozen", config={"lr": 3e-4}, hypothesis="Freezing costs under 1 point of mAP")
for step in range(100):
    run.log({"loss": loss, "val_map": val_map}, step=step)
run.decide("Unfreeze the encoder?", "Keep it frozen", over=["Unfreeze 2 blocks"], why="+0.3 mAP for 3x the time")
run.finish("Held: 0.6 points lower, a third of the cost")
```

When an agent runs the script, the experiment joins that session by itself. When you run it, it gets a round window of its own. For a decision that belongs to no experiment, call `lab.decide(...)` with the same arguments.

![Experiments in one project: their curves, how settings led to results, and a table to sort.](docs/compare.png)

## Commands

| | |
|---|---|
| `labpalace` | Read new sessions and open the timeline |
| `labpalace demo` | Look around with sample data |
| `labpalace connect` | Set up live recording in your agents |
| `labpalace mine` | Read new sessions without opening anything |
| `labpalace recall "learning rate"` | Search past decisions and experiments from the terminal |
| `labpalace merge other.db` | Bring in a palace from another machine, such as a training server |

## Your data

- It lives in `~/.labpalace`, readable only by you. Set `LABPALACE_HOME` to keep it elsewhere.
- API keys, tokens and passwords that it recognises are hidden before anything is saved.
- The site answers only on this computer, needs the key in its link, and loads nothing from the internet.
- Claude Code deletes its transcripts after 30 days unless you change `cleanupPeriodDays`. LabPalace keeps what it has already read.
- Older Antigravity chats are encrypted, so only their plans can be read.
- ChatGPT compresses its older sessions. `pip install '.[zstd]'` lets LabPalace read them if your computer cannot already.
- To remove everything, run `labpalace connect --remove` and `pip uninstall labpalace`, then delete `~/.labpalace`.

## Working on it

```bash
python -m unittest
```

Tested on a Mac with Python 3.9 to 3.15, and in Chromium, Firefox and WebKit, the engine behind Safari. It has not been tried on Linux or Windows yet.

This repository is also a plugin marketplace, so anyone with access to it can add the plugin without pip:

```bash
claude plugin marketplace add Vishu26/labpalace && claude plugin install labpalace@labpalace
codex plugin marketplace add Vishu26/labpalace && codex plugin add labpalace@labpalace
```

The `labpalace/` folder is both the Python package and the plugin, so there is one copy of everything. Reading starts in `mine.py`, each agent has a file in `readers/`, the rules are in `notice.py`, and the site is plain JavaScript in `web/` with no build step.

## Credits

The idea of keeping memories in a palace of wings and rooms comes from [MemPalace](https://github.com/MemPalace/mempalace). The site uses [Preact](https://preactjs.com), [htm](https://github.com/developit/htm), and the Kalnia, Commissioner and Bodoni Moda typefaces, all included with their licences.

MIT licensed.
