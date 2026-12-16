# Daily publication schedule repair

## Goal and authorization

Repair the existing daily Kitchen Systems publisher. The user explicitly authorized implementation, tests, and pushing the tested changes on 2026-12-17.

## Execution plan

1. Reproduce the successful-but-empty publication at New York 03:05 in an isolated fixture.
2. Schedule 07:17 America/New_York, with checks at 10:17, 13:17, 16:17 and 20:17. Keep one Kitchen Systems publication per New York date, including repeated/manual runs.
3. Serialize publishing runs and check out fresh main. Add a read-only post-publication check that warns and fails the job when a due article has not been published and today's allowance has not been used. A normal same-day retry or exhausted queue is healthy.
4. Test the real publisher using temporary copies: winter/summer dates, midnight and early deferrals, retries, delayed publication dates, stale queue metadata, warnings, and unchanged legacy articles.
5. Review the diff, run content/site checks, commit and push only the repair files to main. Verify the remote commit and workflow acceptance.

## Boundaries and acceptance

- No live article body, approval, date, or queue edits during tests; no manual production publishing for verification.
- Keep existing legacy-source behavior and the Kitchen Systems daily limit.
- Warnings appear in Actions annotations and the run summary; the final health step fails so a missing publication is not represented only by a green run. Repository notification delivery still depends on GitHub notification settings.
- GitHub schedules can be delayed or dropped; multiple checks reduce risk but do not guarantee an exact publication time. A workflow that never starts cannot emit its own warning.
- Official schedule/timezone reference: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule

## Validation

- Reproduced the old 03:05 New York successful-but-empty run: the new negative test failed against the old publisher, then passed with the repair.
- `node scripts/check_kitchen_schedule.mjs`: passed 20 sequential daily publications plus same-day retries, manual overrides, winter/summer and DST transition dates, midnight/date rollover, delayed dates, stale queue reconciliation, workflow outputs, read-only warnings/summaries, missing public articles, exhausted/future queues, and unchanged legacy content.
- `node scripts/lint_content.mjs`, `node scripts/lint_site_gate.mjs`, JavaScript syntax checks, and `git diff --check`: passed.
- Diff review: the final check runs after commit/push, including early deferrals; normal daily-limit retries do not produce a false alert. The fixed concurrency group serializes manual and scheduled runs, and explicit main checkout observes preceding publication commits.
- Only the workflow, publisher, regression test, and this record are changed. Article content, queue approval/status/date fields, and site assets are unchanged.
- Deployment evidence (remote main SHA and workflow read-back) is reported in the task completion report.
