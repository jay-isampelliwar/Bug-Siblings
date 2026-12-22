# Bug Siblings

When a bug is fixed in one place, the same mistake is often still there in other places.
This project learns from an old fix, finds its "siblings", proves them with a failing test, and fixes them.

It is a learning project. It started as a hackathon idea, and that version is in the git history.

## Goal

Take **one** real bug from start to end, with very little AI cost:

> pypdf added a size limit to `LZWDecode` (commit `e51d0780`). `ASCII85Decode` had the same problem and got its limit only in December 2026. Can our program find and fix it from the old code?

## Main rule

**AI gives opinions, plain code gives the verdict.** An AI never decides that a test passed.

## Steps of one bug

| Step | Work | Needs AI |
|---|---|---|
| `prove` | Write a test that fails because of the bug | Later |
| `safety_check` | Run the same test on today's pypdf | No |
| `fix` | Change the code | Yes |
| `open_pr` | Save the fix on a local git branch | No |
| `judge` | Run the new test and all old tests | No |
| `learn` | Save what went wrong, for next time | No |

Omega saves each finished step. After a crash or a failed try, finished steps are not repeated.

## Done

- [x] Docker setup, so packages cannot read personal files
- [x] Six fake steps that continue after a crash
- [x] Waiting time between tries, and fresh tries after a restart
- [x] A failed try continues from the failed step
- [x] Only one copy can run, also across containers

- [x] Old pypdf code in `work/pypdf-night`, without any newer commit
- [x] `src/tools/pytest.ts`: run tests with a time limit
- [x] `src/tools/git.ts`: clean branch, changed files, commit
- [x] `prove` and `safety_check` run the real `ASCII85Decode` test
- [x] `open_pr` saves the fix and the new test on a local branch
- [x] `judge` gives the verdict with tests, without AI
- [x] AI Fixer writes the patch, and tries again with the reason when `judge` refuses
- [x] Sandbox for tested code: no internet, no keys, and our own files are read-only
- [x] Spending limit in the code
- [x] Hunter finds `ASCII85Decode` by itself from the old fix
- [x] AI writes the failing test for a suspect, and plain code checks it
- [x] One night run connects all parts: Hunter, test writer, Fixer, judge
- [x] `judge` refuses a fix that uses about as much memory as the old code
- [x] Night run tried on a second old fix, about endless loops
- [x] The Hunter asks if the work ends, so endless loops count as suspects
- [x] Plain code checks that the suspect really runs in the test, in place of looking for its name
- [x] The night run proves the top 5 suspects, because a proof costs only about $0.002
- [x] A failing test counts only when plain code sees the kind of mistake: a loop that does not end, or memory that grows

## Next

1. [ ] Tests should use the public API, so that they also load on the latest release
2. [ ] The test should also use input without `z`, so that a fix that counts only `z` is refused
3. [ ] Lessons from mistakes

## How the night run works

1. `hunt`: the Hunter finds the suspects of the old fix.
2. `prove`: the test writer proves each of the top suspects with a failing test.
3. The fix starts only when that test passes on the latest release. Otherwise the bug may still be open, so it is held for a private report.
4. `fix`: the Fixer writes the patch, and `judge` gives the verdict.

Each part is its own saved task: `<run>/hunt`, `<run>/prove/<name>` and `<run>/fix/<name>`. After a crash, finished parts are not run again. `BUG_SIBLINGS_MAX_SUSPECTS` sets how many suspects are proved, 5 by default.

## How the test writer works

1. It takes the top suspect of a saved hunt, or the one in `BUG_SIBLINGS_SUSPECT`.
2. AI sees the old fix with its test, the suspect code, and the input from the Hunter.
3. Plain code refuses the test when the suspect never runs in it, or when it replaces library code with fake code. A small pytest plugin, `src/tools/python/suspect_called.py`, watches if the suspect function starts, also in another thread.
4. The test must fail on the old code. A broken test, such as a wrong import, does not count.
5. It also runs on the latest release. If it passes there, the bug was real and was fixed later.
6. There are three tries, and each one sees why the one before was refused.

The test is saved in `.omega/proofs/`, which is not in git, because a suspect can be a bug that is still open.

## How the Hunter works

It gets only the old fix, and no hint about the answer.

1. `choose_files`: AI says what the mistake was, and picks up to 6 files from a list of names.
2. `list_places`: AI lists the functions that do the same kind of work. Plain code adds functions with the same name as the fixed one, because AI sometimes forgets them.
3. `doubt_places`: each place without a visible protection gets a second look, which tries to break it. It also says if the work ends on the worst input, so that an endless loop counts as a suspect.

A suspect is only an opinion. Many suspects are wrong, and only a failing test can prove one.

## How the Fixer works

1. It sees the old fix, the file, the failing test and its result.
2. It answers with small edits. Plain code puts them in the file and makes the patch.
3. `judge` decides. When it refuses, the next try also sees the refused patch and the test output.
4. There are three tries, `fix`, `fix_2` and `fix_3`, all with Haiku 5.5.

In the night run, the Fixer gets the file, the name and the test from the Hunter and the test writer.

## What we learned

**The verdict is only as good as the test.** At first the test only asked for `LimitReachedError`. In 3 of 5 runs the AI checked the size after decoding, and `judge` accepted it. That fix used 1.77 GB of memory before it refused. Now the test also measures memory, and the next 6 of 6 runs checked the size first.

**Ask AI for facts, not for decisions.** The Hunter first cleared `ASCII85Decode` with a wrong fact, that the output is always smaller. On the second look it found that `z` becomes 4 bytes, but called it harmless. Now it only tells how much the input can grow, and plain code decides. It gives two numbers, the bytes added once and the bytes for each input byte, so that a fixed header is not counted as growth.

**A test can lie too.** One test replaced a library function with a fake one that raised its own error. It failed, but it showed nothing about the real code. Now plain code refuses such tests.

**A weak test lets a weak fix pass.** In 3 of 3 night runs, the Hunter, the test writer and the Fixer worked by themselves, and `judge` accepted the fix. But 2 of the 3 fixes check the size after decoding, because the AI-written test only asks for `LimitReachedError`.

**So plain code measures the memory, not the AI test.** The old code grew by about 1,800 to 2,400 MB, and so did the two weak fixes. Good fixes, and the latest release, grew by only 1 to 74 MB. Now `judge` refuses a fix that grows by more than half of the old code. In the next 2 night runs, the first fix was weak and was refused, and the second try checked the size before decoding.

In 1 of those 3 runs, the Hunter put another suspect first. Its test could not load on the latest release, so the run held it and did not fix it.

**Look at what runs, not at the text.** The test check first wanted the class name in the test. A method of a base class is often reached through another class, so it refused two fair tests, and the third test called a private class to pass. Now plain code watches if the suspect function really runs. The next test for the same suspect used the public writer class, and passed on the first try.

**Memory questions do not fit every mistake.** On an old fix about endless loops, the Hunter cleared one place although its note said that the recursion never returns, because nothing grows. Now it also answers if the work ends. On that fix, both night runs held a suspect whose test also fails on the latest release. They are kept private.

**Measure before you rank.** On the loop fix, 12 places were suspects. The test writer proved 11 of them on the old code, 3 were already fixed in the latest release, and their fixes were accepted. So the long list was right, and proving more suspects helps more than a better order. One "proof" failed with another error, not a loop. Now plain code refuses such a proof.

We changed the Hunter while looking at this one example. With the final version it found `ASCII85Decode` in 3 of 3 runs, at places 1, 8 and 5 of the list. It also ran on another kind of old fix, but those suspects are not tested.

## How `judge` decides

It refuses the fix at the first check that fails:

1. `fix_exists`: some source file was changed.
2. `changed_files`: only files in `pypdf/` were changed, so old tests cannot be edited.
3. `new_test`: the test that showed the bug now passes.
4. `memory`: when the old code grew by 50 MB or more in the new test, the fix may grow by at most half of that. A plugin, `src/tools/python/memory_peak.py`, measures the growth.
5. `old_tests`: all quick old pypdf tests still pass. Slow tests and tests that need internet are not run.

`npm run start:pypdf` uses a patch written by hand, `fixes/ascii85_limit.patch`, to try everything without AI. The AI must never see this file.

`outcome=succeeded` means all steps ran. Look at `accepted=` in the `judge` line for the verdict.

## Old pypdf code

`npm run setup:target` downloads pypdf only up to commit `1aef6fbb` (Feb 27, 2026), so the AI cannot see the real fix. It also installs the latest pypdf in a separate place for `safety_check`.

The test in `proofs/` fails on this old code and passes on pypdf 7.4.2.

## What counts as proof

The Hunter's facts give the kind of mistake, and plain code checks it on the old code:

- **Too much output:** the memory grows by 50 MB or more.
- **Endless loop:** the suspect, with its inner functions, calls itself more than 100 times, or one call runs for 2 seconds or more, or it still runs when the test ends.
- **Other:** the test fails while the suspect runs.

The plugin `src/tools/python/suspect_called.py` sees these facts. A wrong import or a missing function is an `error`, not proof. The test writer is told the rule of its kind.

## Safety

This repo is public. Do not write names of untested suspects here. If a bug still works in today's pypdf, do not publish it. Keep it in `private/` and report it to the pypdf team.

## Cost

- Only the Fixer and the Hunter need AI.
- Use only Haiku 5.5. One try costs about $0.002, and one hunt about $0.02 to $0.04.
- One test-writer try costs about $0.001 to $0.002.
- One night run costs about $0.03 to $0.05, with 5 suspects.
- All AI calls together stop at $1.00. Change it with `BUG_SIBLINGS_BUDGET_USD`.
- The costs are kept in `.omega/spend.jsonl`. A call cut by a crash is counted with its highest cost.
- Set a spending limit on the API key.

## Commands

```bash
docker compose up -d
docker compose exec dev npm test
docker compose exec dev npm start             # six fake steps
docker compose exec dev npm run setup:target  # once, and after the container is made again
docker compose exec dev npm run start:pypdf   # real test on pypdf with the ready patch, free
docker compose exec dev npm run start:hunter  # AI looks for suspects
docker compose exec dev npm run start:prover  # AI writes a test for the top suspect
docker compose exec dev npm run start:fixer   # same, but AI writes the patch
docker compose exec dev npm run start:night   # all parts in one run, about $0.03
```

A finished task is not run again. To run it once more, give it a new name:

```bash
docker compose exec -e BUG_SIBLINGS_TASK_ID=try-2/ASCII85Decode dev npm run start:fixer
```

Use only `@future-agi/...` packages. Never install anything from `@omega/...`; on npm that name belongs to someone else.

## Folders

| Folder | What is inside |
|---|---|
| `src/` | Entry point, settings and job choice |
| `src/hunt/` | Finds suspects from an old fix |
| `src/prove/` | AI writes a test for a suspect |
| `src/night/` | Connects all parts in one run |
| `src/fix/` | Proves, fixes and judges one bug |
| `src/pipeline/` | Runs the steps, and continues after a crash |
| `src/tools/` | Things that touch the outside: git, pytest, AI, sandbox |
| `src/utils/` | Small helpers: log, lock, text |

`tests/` has the same folders. No code file may have more than 200 lines, and a test checks this.

Code follows one style: no `//` comments except `TODO`, one-line descriptions, and blank lines around blocks.
