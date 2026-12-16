import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';

// Exercise the real publisher only in temporary copies, never the live content.
const root = process.cwd();
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dsg-kitchen-schedule-'));
const queuePath = 'content/scheduled/kitchen-systems-articles.json';
const legacyPaths = ['articles.json', 'nutrient-articles.json', 'food-rhythm-articles.json']
  .map(name => `content/scheduled/${name}`);
const publisherPath = 'scripts/publish_due_articles.mjs';
const originalContent = loadContent(root);
const queue = JSON.parse(fs.readFileSync(path.join(root, queuePath), 'utf8'));
const kitchenSlugs = new Set(queue.map(article => article.slug));
originalContent.articles = originalContent.articles.filter(article => !kitchenSlugs.has(article.slug));
assert.equal(queue.length, 20);
assert.equal(new Set(queue.map(article => article.date)).size, 20);
assert.equal(queue[0].date, '2026-11-25');
assert.equal(queue.at(-1).date, '2026-12-14');
for (const article of queue) {
  assert(['approved', 'published'].includes(article.status));
  assert.equal(article.review.approvedForPublishing, true);
  assert.equal(article.externalAiReview.status, 'passed');
}

function loadContent(directory) {
  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(directory, 'assets/content.js'), 'utf8'), context);
  return JSON.parse(JSON.stringify(context.window.DSG_CONTENT));
}
function fixture(name) {
  const directory = path.join(scratch, name);
  for (const relative of ['assets/content.js', publisherPath, queuePath, ...legacyPaths]) {
    fs.mkdirSync(path.dirname(path.join(directory, relative)), { recursive: true });
    fs.copyFileSync(path.join(root, relative), path.join(directory, relative));
  }
  fs.writeFileSync(path.join(directory, 'assets/content.js'), `window.DSG_CONTENT = ${JSON.stringify(originalContent)};\n`);
  const freshQueue = queue.map(article => {
    const copy = { ...article, status: 'approved' };
    delete copy.publishedOn;
    return copy;
  });
  fs.writeFileSync(path.join(directory, queuePath), JSON.stringify(freshQueue));
  fs.writeFileSync(path.join(directory, 'clock.mjs'), `
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [process.env.CHECK_NOW])); }
  static now() { return new RealDate(process.env.CHECK_NOW).getTime(); }
};
`);
  return directory;
}
function run(directory, timestamp, expectedCount, anytime = '0') {
  const outputPath = path.join(directory, 'publish-output.txt');
  fs.writeFileSync(outputPath, '');
  const result = spawnSync(process.execPath, ['--import', './clock.mjs', publisherPath], {
    cwd: directory, encoding: 'utf8',
    env: { ...process.env, CHECK_NOW: timestamp, PUBLISH_ANYTIME: anytime, GITHUB_OUTPUT: outputPath, GITHUB_STEP_SUMMARY: '' }
  });
  assert.equal(result.status, 0, result.stderr);
  if (expectedCount !== null) assert.match(result.stdout, new RegExp(`Published ${expectedCount} article\\(s\\)\\.`));
  else assert.match(result.stdout, /before 7/);
  const outputs = fs.readFileSync(outputPath, 'utf8');
  assert.match(outputs, new RegExp(`published_count=${expectedCount ?? 0}(?:\\r?\\n|$)`));
  assert.match(outputs, /changed=(true|false)/);
  return loadContent(directory);
}
function check(directory, timestamp, expectedStatus) {
  const before = [queuePath, 'assets/content.js', ...legacyPaths]
    .map(relative => fs.readFileSync(path.join(directory, relative), 'utf8'));
  const summaryPath = path.join(directory, 'health-summary.md');
  const result = spawnSync(process.execPath, ['--import', './clock.mjs', publisherPath, '--check'], {
    cwd: directory, encoding: 'utf8',
    env: { ...process.env, CHECK_NOW: timestamp, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: summaryPath }
  });
  assert.equal(result.status, expectedStatus, result.stderr || result.stdout);
  assert.equal(result.stdout.includes('::warning'), expectedStatus === 1);
  if (expectedStatus === 1) assert.match(result.stdout, /No publication|missing from public content/);
  assert.match(fs.readFileSync(summaryPath, 'utf8'), /Daily publication check/);
  assert.deepEqual([queuePath, 'assets/content.js', ...legacyPaths]
    .map(relative => fs.readFileSync(path.join(directory, relative), 'utf8')), before, 'Health check must not change public content or queues.');
}
try {
  // Reproduce the production failure: a due item was skipped at NY 03:05,
  // but the workflow looked successful. The read-only health check must fail.
  const early = fixture('early-warning');
  run(early, '2026-12-15T08:05:00Z', null);
  check(early, '2026-12-15T08:05:00Z', 1);
  check(early, '2026-12-15T13:17:00Z', 1); // A missed publication after 07:00 also alerts.
  run(early, '2026-12-15T13:17:00Z', 1);
  check(early, '2026-12-15T13:17:00Z', 0); // Backlog is normal once today's one article is public.
  const daily = fixture('daily');
  run(daily, '2026-11-24T13:00:00Z', 0);
  check(daily, '2026-11-24T13:00:00Z', 0); // Future approved articles are not overdue.
  run(daily, '2026-11-25T11:59:00Z', null);
  for (let day = 1; day <= 20; day++) {
    const date = new Date(Date.UTC(2026, 10, 24 + day)).toISOString().slice(0, 10);
    const published = run(daily, `${date}T12:00:00Z`, 1);
    assert.equal(published.articles.length, originalContent.articles.length + day);
    assert.equal(published.articles[0].slug, queue[day - 1].slug);
    assert.deepEqual(published.articles[0].body, queue[day - 1].body);
    run(daily, `${date}T13:00:00Z`, 0);
  }
  const finished = JSON.parse(fs.readFileSync(path.join(daily, queuePath), 'utf8'));
  assert(finished.every(article => article.status === 'published'));
  assert.equal(new Set(finished.map(article => article.publishedOn)).size, 20);
  const finalContent = loadContent(daily);
  check(daily, '2026-12-15T13:17:00Z', 0); // Exhausted queue does not alert.
  const originalSlugs = new Set(originalContent.articles.map(article => article.slug));
  assert.deepEqual(finalContent.articles.filter(article => originalSlugs.has(article.slug)), originalContent.articles);
  for (const relative of legacyPaths) {
    assert.equal(fs.readFileSync(path.join(daily, relative), 'utf8'), fs.readFileSync(path.join(root, relative), 'utf8'));
  }
  const delayed = fixture('delayed');
  const catchup = run(delayed, '2026-11-30T12:00:00Z', 1);
  assert.equal(catchup.articles[0].date, '2026-11-30');
  run(delayed, '2026-11-30T13:00:00Z', 0);
  run(delayed, '2026-12-01T12:00:00Z', 1);
  // UTC timestamps covering EST, EDT, both DST changes, and local midnight.
  for (const [name, before, after] of [
    ['winter', '2027-01-01T11:59:00Z', '2027-01-01T12:17:00Z'],
    ['summer', '2027-07-01T10:59:00Z', '2027-07-01T11:17:00Z'],
    ['spring-forward', '2027-03-14T07:00:00Z', '2027-03-14T11:17:00Z'],
    ['fall-back', '2027-11-07T06:30:00Z', '2027-11-07T12:17:00Z']
  ]) {
    const directory = fixture(name);
    run(directory, before, null);
    run(directory, after, 1);
    run(directory, after, 0);
    check(directory, after, 0);
  }
  const midnight = fixture('midnight');
  run(midnight, '2026-12-15T05:00:00Z', null);
  assert.equal(loadContent(midnight).articles.length, originalContent.articles.length);
  run(midnight, '2026-12-15T05:00:00Z', 1, '1'); // Manual override still obeys the daily cap.
  run(midnight, '2026-12-15T06:00:00Z', 0, '1');
  check(midnight, '2026-12-15T06:00:00Z', 0);
  run(midnight, '2026-12-16T04:59:00Z', 0);
  run(midnight, '2026-12-16T05:00:00Z', null);
  run(midnight, '2026-12-16T12:17:00Z', 1);

  // Stale queue markers must not permit a second real publication that day.
  const stale = fixture('stale-marker');
  run(stale, '2026-12-15T12:17:00Z', 1);
  const staleQueue = JSON.parse(fs.readFileSync(path.join(stale, queuePath), 'utf8'));
  staleQueue[0].status = 'approved';
  delete staleQueue[0].publishedOn;
  fs.writeFileSync(path.join(stale, queuePath), JSON.stringify(staleQueue));
  run(stale, '2026-12-15T15:17:00Z', 0);
  assert.equal(loadContent(stale).articles.length, originalContent.articles.length + 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(stale, queuePath), 'utf8'))[0].publishedOn, '2026-12-15');
  check(stale, '2026-12-15T15:17:00Z', 0);
  const broken = fixture('missing-public-article');
  const brokenQueue = JSON.parse(fs.readFileSync(path.join(broken, queuePath), 'utf8'));
  brokenQueue.forEach(article => { article.status = 'published'; });
  fs.writeFileSync(path.join(broken, queuePath), JSON.stringify(brokenQueue));
  check(broken, '2026-12-15T12:17:00Z', 1);
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/publish-daily.yml'), 'utf8');
  assert.match(workflow.split('\n').find(line => line.includes('git add ')), /content\/scheduled\/kitchen-systems-articles\.json/);
  assert.match(workflow, /cron: "17 7,10,13,16,20 \* \* \*"\s+timezone: "America\/New_York"/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /ref: main/);
  assert.match(workflow, /if: always\(\) && steps\.publish\.outcome == 'success'\s+run: node scripts\/publish_due_articles\.mjs --check/);
  assert(workflow.indexOf('git push') < workflow.indexOf('Verify due articles were published'));
  console.log('Kitchen schedule checks passed: 20 daily publications; retries/manual cap; EST/EDT/DST/midnight; delayed dates; stale markers; read-only warnings/summaries; exhausted queue; unchanged legacy content; workflow safety.');
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
