import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = process.cwd();
const contentPath = path.join(root, "assets", "content.js");
const scheduledSources = [
  {
    path: path.join(root, "content", "scheduled", "articles.json"),
    plannedArticleDayOffset: 0
  },
  {
    path: path.join(root, "content", "scheduled", "nutrient-articles.json")
  },
  {
    path: path.join(root, "content", "scheduled", "food-rhythm-articles.json")
  },
  {
    path: path.join(root, "content", "scheduled", "kitchen-systems-articles.json"),
    dailyLimit: 1
  }
];

function setOutput(name, value) {
  if (!process.env.GITHUB_OUTPUT) return;
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function easternParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    hour: Number(values.hour)
  };
}

function loadContent() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(contentPath, "utf8"), context, { filename: contentPath });
  return context.window.DSG_CONTENT;
}

function writeContent(content) {
  const source = `window.DSG_CONTENT = ${JSON.stringify(content, null, 2)};\n`;
  fs.writeFileSync(contentPath, source);
}

const now = easternParts();
const content = loadContent();
const sourceRecords = scheduledSources.map((source) => ({
  ...source,
  articles: JSON.parse(fs.readFileSync(source.path, "utf8")),
  changed: false
}));
const existing = new Map(content.articles.map((article) => [article.slug, article]));

// Count the public article date, so stale queue metadata cannot allow a second
// publication on the same New York date.
function publishedToday(source) {
  return source.articles.filter((article) => existing.get(article.slug)?.date === now.date).length;
}

function checkPublication() {
  const warnings = [];
  const rows = [];
  for (const source of sourceRecords) {
    const name = path.basename(source.path);
    const due = source.articles.filter((article) =>
      article.status === "approved" && article.date <= now.date && !existing.has(article.slug)
    ).length;
    const today = publishedToday(source);
    const missing = source.articles.filter((article) =>
      article.status === "published" && !existing.has(article.slug)
    ).length;
    if (missing) warnings.push(`${name}: ${missing} published queue item(s) are missing from public content.`);
    if (due && (!source.dailyLimit || today < source.dailyLimit)) {
      warnings.push(`No publication for ${name}: ${due} approved article(s) are due; ${today} public article(s) dated ${now.date} America/New_York. Current local hour: ${now.hour}.`);
    }
    rows.push(`| ${name} | ${due} | ${today} | ${source.dailyLimit || "unchanged"} |`);
  }
  for (const message of warnings) console.log(`::warning title=Daily publication missing::${message}`);
  const summary = [
    "## Daily publication check", "",
    `New York date: ${now.date}; local hour: ${now.hour}.`, "",
    "| Queue | Due and unpublished | Public today | Daily limit |",
    "| --- | ---: | ---: | --- |", ...rows, "",
    ...(warnings.length ? warnings.map(message => `- WARNING: ${message}`) : ["Healthy: no publication is missing. Same-day retries respect the daily limit."]), ""
  ].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  return warnings.length === 0;
}

console.log(`New York publication date: ${now.date}; hour: ${now.hour}; event: ${process.env.GITHUB_EVENT_NAME || "local"}; schedule: ${process.env.PUBLISH_SCHEDULE || "none"}.`);
if (process.argv.includes("--check")) {
  process.exit(checkPublication() ? 0 : 1);
}
if (now.hour < 7 && process.env.PUBLISH_ANYTIME !== "1") {
  console.log(`Not publishing because America/New_York hour is ${now.hour}, before 7.`);
  setOutput("changed", "false");
  setOutput("published_count", "0");
  process.exit(0);
}

let publishedCount = 0;
let changed = false;

for (const source of sourceRecords) {
  let sourcePublishedToday = publishedToday(source);
  for (const article of source.articles) {
    const plannedArticle = Number.isInteger(source.plannedArticleDayOffset)
      ? content.plannedArticles?.find((item) => item.day === article.day + source.plannedArticleDayOffset)
      : undefined;
    if (plannedArticle && plannedArticle.status !== article.status) {
      plannedArticle.status = article.status;
      changed = true;
    }

    if (article.status === "published" && existing.has(article.slug)) {
      const existingArticle = existing.get(article.slug);
      if (article.seo && !existingArticle.seo) {
        existingArticle.seo = article.seo;
        changed = true;
      }
      if (article.author && !existingArticle.author) {
        existingArticle.author = article.author;
        changed = true;
      }
      continue;
    }

    if (article.status !== "approved") continue;
    if (article.date > now.date) continue;
    if (existing.has(article.slug)) {
      const existingArticle = existing.get(article.slug);
      if (article.seo && !existingArticle.seo) {
        existingArticle.seo = article.seo;
        changed = true;
      }
      if (article.author && !existingArticle.author) {
        existingArticle.author = article.author;
        changed = true;
      }
      article.status = "published";
      if (source.dailyLimit) article.publishedOn = existingArticle.date;
      if (plannedArticle) plannedArticle.status = "published";
      source.changed = true;
      changed = true;
      continue;
    }

    if (source.dailyLimit && sourcePublishedToday >= source.dailyLimit) continue;

    const publishedArticle = {
      slug: article.slug,
      date: source.dailyLimit ? now.date : article.date,
      category: article.category,
      title: article.title,
      summary: article.summary,
      author: article.author,
      seo: article.seo,
      body: article.body
    };
    content.articles.unshift(publishedArticle);
    article.status = "published";
    if (plannedArticle) plannedArticle.status = "published";
    existing.set(article.slug, publishedArticle);
    publishedCount += 1;
    if (source.dailyLimit) {
      article.publishedOn = now.date;
      sourcePublishedToday += 1;
    }
    source.changed = true;
    changed = true;
  }
}

if (changed) {
  writeContent(content);
  for (const source of sourceRecords) {
    if (source.changed) fs.writeFileSync(source.path, `${JSON.stringify(source.articles, null, 2)}\n`);
  }
}

setOutput("changed", changed ? "true" : "false");
setOutput("published_count", String(publishedCount));
console.log(`Published ${publishedCount} article(s).`);
