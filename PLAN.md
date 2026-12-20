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

## Next

1. [ ] `judge` runs the new test and all old tests (no AI)
2. [ ] `open_pr` saves the fix on a local branch (no AI)
3. [ ] Fixer with a cheap model, and `judge` decides
4. [ ] Hunter finds `ASCII85Decode` by itself from the old fix
5. [ ] Lessons from mistakes

## Old pypdf code

`npm run setup:target` downloads pypdf only up to commit `1aef6fbb` (Feb 27, 2026), so the AI cannot see the real fix. It also installs the latest pypdf in a separate place for `safety_check`.

The test in `proofs/` fails on this old code and passes on pypdf 7.4.2.

## What counts as proof

- **No size limit:** a crafted input gives more than 75 MB, and `LimitReachedError` is not raised.
- **Endless loop:** the test does not finish in the time limit, or raises `RecursionError`.

A wrong import or a missing function is an `error`, not proof.

## Safety

This repo is public. If a bug still works in today's pypdf, do not publish it. Keep it in `private/` and report it to the pypdf team.

## Cost

- Only the Fixer and the Hunter need AI.
- Use a cheap model first, and a bigger one only when it fails twice.
- Set a spending limit on the API key.

## Commands

```bash
docker compose up -d
docker compose exec dev npm test
docker compose exec dev npm start             # six fake steps
docker compose exec dev npm run setup:target  # once, and after the container is made again
docker compose exec dev npm run start:pypdf   # real test on pypdf
```

Use only `@future-agi/...` packages. Never install anything from `@omega/...`; on npm that name belongs to someone else.

Code follows one style: no `//` comments except `TODO`, one-line descriptions, and blank lines around blocks.
