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

## Next

1. [ ] Get the old pypdf code in `work/pypdf-night` (no AI)
2. [ ] `src/tools/pytest.ts`: run tests with a time limit, and return `passed`, `failed`, `timeout` or `error` (no AI)
3. [ ] Write the `ASCII85Decode` test by hand, and make `prove` run it (no AI)
4. [ ] `src/tools/git.ts`: clean folder, branch, commit (no AI)
5. [ ] Fixer with a cheap model, and `judge` decides
6. [ ] Hunter finds `ASCII85Decode` by itself from the old fix
7. [ ] Lessons from mistakes

## Old pypdf code

Stop at commit `1aef6fbb` (Feb 27, 2026), so that the AI cannot see the real fix:

```bash
mkdir -p work && cd work
git clone https://github.com/py-pdf/pypdf pypdf-night
cd pypdf-night
git checkout -B night 1aef6fbb
git submodule update --init
```

This folder still has the newer commits inside `.git`. Before step 6, remove them or give the AI a clean copy.

Use Python 3.12. One old test fails on Python 3.15 only because of changed wording.

## What counts as proof

- **No size limit:** a crafted input gives more than 75 MB, and `LimitReachedError` is not raised.
- **Endless loop:** the test does not finish in the time limit, or raises `RecursionError`.

A wrong import or a missing function is an `error`, not proof.

## Safety

This repo is public. If a bug still works in today's pypdf, do not publish it. Keep it in `private/` and report it to the pypdf team.

## Cost

- Steps 1 to 4 need no AI.
- Use a cheap model first, and a bigger one only when it fails twice.
- Set a spending limit on the API key.

## Commands

```bash
docker compose up -d
docker compose exec dev npm test
docker compose exec dev npm start
```

Use only `@future-agi/...` packages. Never install anything from `@omega/...`; on npm that name belongs to someone else.

Code follows one style: no `//` comments except `TODO`, one-line descriptions, and blank lines around blocks.
