# Bug Siblings: implementation plan

**Hackathon:** Night Shift (WeMakeDevs). **Last time to submit:** Wed, Dec 23, 2026, 11:59 PM IST.

**One line:** When a bug is fixed in one place, the same mistake is often still there in other places. Our agents learn from old security fixes, find those "siblings" at night, prove them, fix them, and write a morning report.

**Goal:** the three main prizes ($1,500 + $1,000 + $1,000). Ask in the WeMakeDevs Discord if one team can win more than one.

---

## 1. Rules we must not break

| Rule | What we do |
|---|---|
| Tirion must be the main tool we build with | All project code is written by Tirion. Other tools (like Claude for this plan) are listed in the README |
| Agents must run on Omega | All five agents and the saved steps use Omega |
| 6 hours without touching | One full night run. Even answering a question counts as touching |
| Pull-the-plug test | Done **separately** from the 6-hour run, because restarting by hand is touching |
| Main branch passes the event's SonarQube gate | Connect SonarQube on the first day, not the last day |
| Public repo, open-source license, no secrets | MIT license, `.env.example`, keys only in `.env` |
| No faked logs or staged demos | Report shows failures also |

---

## 2. Two repos

**Repo A: `bug-siblings`** (this is what we submit)
Our TypeScript code: agents, saved steps, report. It has its own SonarQube project.

**Repo B: `pypdf-night`** (the agents work on this)
A copy of pypdf, stopped at commit `1aef6fbb` (Feb 27, 2026). It also has its own SonarQube project.

Do **not** use GitHub's Fork button for Repo B. A fork brings all newer commits, and the agents could see the answers. Push only the old history:

```bash
git clone https://github.com/py-pdf/pypdf pypdf-night
cd pypdf-night
git checkout -B main 1aef6fbb
git submodule update --init
git remote set-url origin <our new empty repo>
git push origin main        # only main. No tags, no other branches
```

After this, the agents must use a fresh clone of **our** repo, because the folder above still has the newer commits inside `.git`.

Keep pypdf's own LICENSE file as it is.

### What we already checked

- 19 `SEC:` commits are in the old history. 16 of them change pypdf code, so 16 are useful.
- 69 `ROB:` (robustness) commits since 2024 are there too. This is the extra queue if the first one finishes early.
- 66 `SEC:` commits came **after** our stop point. These are the answer key.
- Fast tests at the old commit: 760 passed, 1 failed, in about 11 seconds.
- That 1 failure (`test_parse_bfchar`) is only a wording change in Python 3.15. **Use Python 3.12.**
- `ASCII85Decode` has no size limit in the old code, though Flate, LZW and RunLength have one. So at least one real sibling is waiting.

---

## 3. The five agents

| Agent | Runs on | Job | Output |
|---|---|---|---|
| **Historian** | Omega | Reads one old fix and writes the mistake in plain words | `pattern.json` |
| **Hunter** | Omega | Searches the code for the same mistake, after reading past lessons | List of suspects |
| **Prover** | Omega, test written by Tirion | Makes a test that fails because of the bug | A failing test |
| **Fixer** | Omega, fix written by Tirion | Hands the bug to Tirion to fix | A branch and PR |
| **Judge** | Omega + plain code | Checks tests and SonarQube, then merges or rejects | Verdict and lesson |

Main rule: **agents give opinions, plain code gives the verdict.** An AI never decides "test passed" or "gate passed". Code reads the pytest exit code and the SonarQube result.

### Flow for one old fix

1. Historian reads commit `e51d0780` (LZWDecode got a size limit).
2. It writes the pattern: "a decoder gives output without any size limit".
3. Hunter reads the lessons, then finds `ASCII85Decode` in `filters.py`.
4. Prover asks Tirion for a test. Code runs it on the old code, and it must fail.
5. Safety check: code runs the same test on today's pypdf (see section 13).
6. Fixer asks Tirion to fix `ASCII85Decode`.
7. Judge runs the new test, all old tests and SonarQube.
8. All green: merge. Anything red: one more try, then "needs human".
9. A lesson is saved in both cases.

### What counts as proof

We accept only two kinds of proof at first, because a machine can check both:

- **Endless loop or recursion:** the test does not finish in the time limit, or raises `RecursionError`.
- **No size limit:** a crafted input gives output over 75 MB, and `LimitReachedError` is not raised.

A test that fails for another reason (wrong import, missing function) is **not** proof. Code must check the failure reason also.

### Judge's checklist (all must be true)

1. New test fails on the code before the fix.
2. New test passes after the fix.
3. All old fast tests still pass.
4. The fix did not change the new test or delete any old test.
5. The fix touches only a few files under `pypdf/`.
6. Tirion's own SonarQube check is clean.
7. SonarQube quality gate on the PR is passed.

---

## 4. Self-learning

The agent saves a lesson when something goes wrong:

| What went wrong | Lesson example |
|---|---|
| Prover could not make it fail | "This loop already has a visited set. Not a bug." |
| Old tests broke after the fix | "Do not lower a limit below 75 MB; real files need it." |
| SonarQube rejected the fix | "Do not add another nested `if` here; move it to a helper." |

How it works:

1. Judge or Prover writes the lesson with its reason and the evidence.
2. It is saved in Omega's `FileMemoryStore` with scope `workspace`.
3. Before each new job, Hunter and Fixer read the 5 most useful lessons.
4. The log notes which lesson was used in which job.

Omega's automatic memory stays only inside one session by default, so we must save lessons ourselves with `workspace` scope.

**How we prove it learns:** compare the false-alarm rate in the first half and the second half of the night. If it did not improve, the report says so honestly.

---

## 5. Saved steps and restart

This is the most important technical part, because the judges test it themselves for the top finalists.

Each suspect is one Omega durable task. Each agent's work is one step in it.

```
taskId:  commit-e51d0780/ASCII85Decode
steps:   prove -> safety_check -> fix -> open_pr -> judge -> learn
```

Historian and Hunter run as a separate task for each commit (`commit-e51d0780/scan`), because the number of suspects is not known before.

Functions to use, from `@future-agi/omega-core`:

- `SqliteOmegaDurableTaskJournalStore.open(path)`: saves each step on disk.
- `runOmegaDurableTaskEpoch`: runs the steps and skips the finished ones.
- `planOmegaDurableTaskRecovery`: finds the step that was cut in the middle.

### We tested this already (version 1.8.1)

We killed this same 6-step job during `fix` and started it again. `prove` and `safety_check` did not run again.

But there was **one trap**. A simple restart was refused, because Omega keeps the cut step locked for 10 minutes. So on startup we must do this:

1. Make sure no other copy is running (lock file with process id).
2. Call `planOmegaDurableTaskRecovery` with `staleAfterMs: 0`.
3. Pass its `unsafeStartedStepIds` as `takeOverStepIds` to the run.

More things to remember:

- The cut step runs **again**. So each step must be safe to run two times.
- `fix` first resets the folder to a clean state.
- `open_pr` first checks if the PR is already there.
- `judge` first checks if the PR is already merged.
- A failed task cannot run again with the same id. Use `attempt-2` as the new `epochId`.

---

## 6. Connecting the tools

### Everything runs inside Docker

Nothing is installed on the Mac itself. `docker/Dockerfile` and `compose.yaml` make a container with Tirion, Omega, Node 24 and Python 3.12. It sees only this project folder, not the Mac's home folder or SSH keys.

```bash
docker compose up -d            # start it
docker compose exec dev tirion  # open Tirion
docker compose exec dev bash    # open a terminal inside
docker compose stop             # stop it
```

Package install scripts are blocked inside. If some package needs its script, check that package first.

### Omega packages

Run this inside the container:

```bash
npm install @future-agi/omega-core @future-agi/omega-sdk @future-agi/omega-memory
```

**Never install anything from `@omega/...`.** Omega's own docs show `@omega/core` in the examples, but on npm that name belongs to someone else. Always write `@future-agi/omega-core`.

### Calling Tirion from our code

```bash
tirion --prompt @task.md \
  --cd ./work/pypdf-night \
  --access workspace \
  --prompt-permission-mode fail-on-ask \
  --timeout 1200 \
  --result-file result.json
```

- `workspace` access lets it edit files and run tests without asking.
- `fail-on-ask` stops the run instead of waiting for a human at 3 AM.
- Exit code 0 is done, 1 is failed, 75 is connection lost (safe to run again), 143 is timeout.
- We made this command from the documented flags. Test it on the first day.

Check that SonarQube found nothing in the change:

```bash
jq -e '.vortex.analysis | .scope == "task_changes" and .change_status == "clean"' result.json
```

### SonarQube, used at two places

1. **Inside Tirion:** connect it once with `tirion vortex setup`. Tirion then checks its own fix.
2. **On the PR:** GitHub Actions runs the scan, and Judge reads the quality gate before merging.

This gives us the "best" level on the hackathon page: every code change goes to Tirion, and nothing merges until SonarQube passes it.

The page does not say what is inside the event's gate. Ask in Discord. Sonar's normal gate needs 80% test coverage on new code, so we write tests from the first day.

---

## 7. Folder structure (Repo A)

```
bug-siblings/
  src/
    index.ts            start, restart, stop
    queue.ts            list of old fixes to study
    pipeline.ts         Omega tasks and steps
    agents/
      historian.ts
      hunter.ts
      prover.ts
      fixer.ts
      judge.ts
    tools/
      tirion.ts         runs Tirion, reads result.json
      sonar.ts          reads the quality gate
      pytest.ts         runs tests with time limit
      git.ts            branch, reset, PR, merge
    memory/lessons.ts   save and read lessons
    log.ts              timestamped log
    report.ts           morning report
  scripts/score.ts      compares with the answer key, run only after the night
  tests/
  runs/                 logs we submit
  .env.example
  LICENSE
  README.md
```

---

## 8. Keeping the night run alive

- [ ] Mac plugged in, lid open, and started with `caffeinate -is docker compose exec dev npm run night`.
- [ ] Project kept on the Mac's internal disk. If the T7 drive disconnects, the run dies.
- [ ] Spending limit set on the model provider's site.
- [ ] Our own limit also: stop new jobs when the total cost crosses `MAX_COST_USD`.
- [ ] Every Tirion and pytest call has a time limit.
- [ ] When the internet goes, wait and try again. Do not stop.
- [ ] One log line every 5 minutes, so the 6 hours are easy to prove.
- [ ] If the `SEC:` queue finishes early, continue with `ROB:` commits.
- [ ] Automatic Mac updates are off, and heavy apps are closed.

---

## 9. Morning report

One HTML page and one short text version. It has:

1. **Top line:** "Found 5 siblings, fixed 3, 2 need you."
2. **Family tree:** the old fix on top, and its siblings below it.
3. **Proof for each fix:** failing test, passing test, SonarQube result, PR link.
4. **What went wrong:** false alarms, rejected fixes, restarts.
5. **Lessons learned tonight.**
6. **Needs human:** things the agents did not trust themselves to do.
7. **Cost and time.**

After the night, `score.ts` adds the best line: "X of our siblings were also fixed by the real pypdf team, months later." The safety check already tells us this: the test fails on the old code but passes on today's pypdf. Check each one by eye before claiming it.

Be honest in the README: the AI model may already know some pypdf fixes from its training, so this score is a sign, not a perfect exam.

---

## 10. Day by day

### Dec 20 (Sunday), today: build the whole flow

Do it in this order. Do not start the next one until this one works.

**Setup**

- [ ] Both of you register on the hackathon page.
- [x] Tirion and Omega are installed inside the Docker container.
- [ ] Get one model API key and set the spending limit.
- [ ] Create the SonarQube Cloud account with GitHub.
- [ ] Create Repo A and Repo B, and connect both to SonarQube.
- [ ] Ask in Discord: event quality gate, winning more than one prize, free credits.

**Build**

1. `pipeline.ts` with fake steps, and the kill-and-restart test (prompt in section 14).
2. `tirion.ts`: run Tirion on Repo B and read `result.json`.
3. `pytest.ts`, `git.ts` and `sonar.ts`.
4. Real Historian and Hunter, only on commit `e51d0780`.
5. Prover, safety check, Fixer and Judge, only for `ASCII85Decode`.
6. Lessons: save and read.
7. Log with a line every 5 minutes, and a simple morning report.

**Ready for the night when:** one sibling goes from old commit to merged PR without your help, and the log is working.

### Dec 20, night: first 6-hour run

Try on 2 commits first and check the cost. Then start the full queue before sleeping and do not touch it.

If the flow is not ready by night, run whatever works. We still have two more nights.

### Dec 21: fix and finish

1. Read the log and fix what broke.
2. Make the family tree report look good.
3. Do the pull-the-plug test 5 times, killing at a different step each time.
4. Run `score.ts`, record the video and finish the README.
5. If the first run was good, submit today.

### Dec 21, night: second run, only if needed

Run again if the first one stopped before 6 hours, or if lessons were not working.

### Dec 22 and 23: spare days

Only for problems and polishing. Last time is Dec 23, 11:59 PM IST.

### If time is short, cut in this order

1. Text version of the report
2. The `ROB:` queue
3. Second try after a failed fix

**Never cut:** restart, SonarQube gate, 6-hour log, proof by failing test.

---

## 11. Work split for two people

| Person 1 | Person 2 |
|---|---|
| Omega tasks, restart, lessons | Tirion, pytest, git, SonarQube |
| Historian and Hunter | Prover, Fixer and Judge |
| Night run and log | Report, README and video |

Agree on the JSON files between the agents first. Then both can work without waiting.

---

## 12. Three-minute video

| Time | Show |
|---|---|
| 0:00 to 0:20 | The problem: one bug fixed, its siblings still alive |
| 0:20 to 0:45 | Tirion building our project |
| 0:45 to 1:25 | One sibling: pattern, failing test, Tirion's fix, green SonarQube gate |
| 1:25 to 2:05 | Kill the program in the middle, start again, finished steps are skipped |
| 2:05 to 2:25 | The 6-hour log with start and end time |
| 2:25 to 2:50 | Morning report: family tree, lessons, honest failures |
| 2:50 to 3:00 | Score against the real pypdf fixes |

---

## 13. Main risks

| Risk | What we do |
|---|---|
| Hunter finds too many false bugs | No failing test means no fix. At most 5 suspects per commit |
| Event gate fails on main | Connect on day one, look at it after every push |
| Cost goes high | Cheap model for Historian and Hunter, strong model for Tirion |
| Agents see the answers | Clean history in Repo B, and block internet for Tirion's commands. Test this block before the night run |
| A found bug is still open in today's pypdf | Automatic safety check, see below |

### Safety check for bugs that are still open today

Our repos, PRs and logs are public. If we show a bug that still works in today's pypdf, bad people can use it. So code checks this **before** any branch or PR is made:

1. Install the latest pypdf in a separate Python environment, in a folder the agents cannot read.
2. Run Prover's test there.
3. **Test passes:** the real team already fixed it. Continue to the fix.
4. **Test fails:** it may still be open. Stop this job and make no PR.
5. Save it only in a private folder that is in `.gitignore`. The public log says just "1 item held for private report".
6. In the morning, check it by hand and report it privately to the pypdf team.

The agents get only "continue" or "held" from this step, never the new code.

---

## 14. First prompt for Tirion

Open Tirion inside the empty `bug-siblings` folder, with this file in it, and paste:

```
Read PLAN.md fully. We are building Bug Siblings for the Night Shift hackathon.

Build only this first part now:
1. A TypeScript project for Node 22.18 or later, with tests and coverage.
2. src/pipeline.ts: one durable task with the steps prove, safety_check, fix, open_pr, judge, learn.
   Use SqliteOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch and
   planOmegaDurableTaskRecovery from @future-agi/omega-core.
3. Use fake steps that only wait 5 seconds and write a log line.
4. On startup, recover as written in section 5 of PLAN.md, including the takeover trap.
5. A test that kills the process with SIGKILL during "fix", starts it again, and checks
   that "prove" ran only once and all steps finished.

Never install anything from the @omega scope. Use only @future-agi packages.
Do not build the real agents yet. Run the tests and show me the result.
```

When this passes, continue with the Build list in section 10, one item at a time.
