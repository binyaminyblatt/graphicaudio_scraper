import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { extractProduct, normalizeIsbn, originalUrl } from "./product.js";

const keyFor = ({ link, wayback_link }) => JSON.stringify([link, wayback_link ?? null]);
const identity = ({ link, wayback_link }) => ({ link, ...(wayback_link && { wayback_link }) });
const creditFields = ["creditVersion", "creditRows", "credits", "creditReview", "creditStatus", "creditsSourceUrl"];
const titleFields = ["rawtitle", "title", "seriesPosition", "partNumber", "partCount", "episodeNumber", "episodePart", "totalParts", "episodeCode"];
const carryFields = ["cover", "seriesName", "subtitle", "author", "genre", "description", "copyright", "sku", "runningTimeText", "contentRating"];

function originalIdentity(url) {
  if (!url) return null;
  const { host, pathname, search } = new URL(url);
  return `${host}${pathname}${search}`;
}

function validEntry(entry) {
  if (!entry || typeof entry.link !== "string" || !originalUrl(entry.link) || typeof entry.html !== "string" || !entry.html.trim()) return false;
  if (entry.wayback_link !== undefined && (typeof entry.wayback_link !== "string" || !originalUrl(entry.wayback_link))) return false;
  if (entry.credits !== undefined && (!entry.wayback_link || typeof entry.credits?.html !== "string" || typeof entry.credits?.url !== "string")) return false;
  return true;
}

function readCapture(base, file) {
  if (!file || /^[a-z][a-z0-9+.-]*:\/\//i.test(file)) throw new Error("Capture must be a local file path");
  const filename = path.resolve(base, file);
  if (!fs.statSync(filename).isFile()) throw new Error("Capture must be a regular file");
  return fs.readFileSync(filename, "utf8");
}

function copyGroup(to, from, fields) {
  for (const key of fields) {
    if (Object.hasOwn(from, key)) to[key] = from[key];
    else delete to[key];
  }
}

function rowLabels(rows) {
  const counts = new Map();
  for (const row of rows) {
    const label = row.label.toLowerCase().replace(/:\s*$/, "");
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return counts;
}

function losesCreditEvidence(previous, product, coverage) {
  if (!product.creditRows.some(row => row.text)) return "no_credit_rows";
  if (coverage.issues.some(issue => issue.field === "credits")) return "linked_credit_capture_incomplete";
  const oldRows = previous.creditRows?.filter(row => row.text) ?? [];
  const newLabels = rowLabels(product.creditRows.filter(row => row.text));
  if ([...rowLabels(oldRows)].some(([label, count]) => (newLabels.get(label) ?? 0) < count)) return "fewer_credit_rows";
  if ((previous.credits?.length ?? 0) > product.credits.length) return "fewer_structured_credits";
  if ((previous.cast?.length ?? 0) > product.cast.length) return "fewer_legacy_cast_entries";
  return null;
}

// ISBN-10 and 978 ISBN-13 identify the same edition with different checksums.
function isbnIdentity(value) {
  const isbn = normalizeIsbn(value);
  if (!isbn) return null;
  return isbn.length === 10 ? "978" + isbn.slice(0, 9) : isbn.slice(0, 12);
}

function mergeProduct(previous, product, coverage, item) {
  const merged = { ...previous };
  item.preserved = [];
  const preserve = (field, reason) => item.preserved.push({ field, reason });
  for (const field of carryFields) {
    if (product[field] && !(field === "subtitle" && product.wayback_link && previous[field])) merged[field] = product[field];
  }

  const hadParts = previous.partNumber != null || Number(previous.totalParts) > 1 || Number(previous.episodePart) > 1;
  const hadPosition = previous.seriesPosition != null || previous.episodeNumber != null || previous.episodeCode != null;
  if (coverage.issues.some(issue => issue.field === "partNumber")
      || (hadParts && !product.partNumber) || (hadPosition && product.seriesPosition == null)) {
    preserve("title", "title_markers_incomplete");
  } else copyGroup(merged, product, titleFields);

  if (product.releaseDateLocal) copyGroup(merged, product, ["releaseDate", "releaseDateLocal"]);
  const lookup = previous.asinSource?.type === "isbn_lookup";
  const prior = isbnIdentity(previous.isbn);
  if (product.isbn) {
    if (previous.asin && !lookup && prior && prior !== isbnIdentity(product.isbn)) {
      // Legacy ASINs can be manual. Hold the conflicting pair for review.
      preserve("isbn", "isbn_change_requires_asin_review");
    } else copyGroup(merged, product, ["isbn", "isbnSource"]);
  }
  if (lookup && isbnIdentity(previous.asinSource.isbn ?? previous.isbn) !== isbnIdentity(merged.isbn)) {
    if (merged.asin || merged.asinSource) item.asinInvalidated = true;
    delete merged.asin;
    delete merged.asinSource;
  }

  const creditLoss = losesCreditEvidence(previous, product, coverage);
  if (creditLoss) {
    preserve("cast", creditLoss);
    if (previous.creditVersion) preserve("credits", creditLoss);
  } else merged.cast = product.cast;
  if (!creditLoss || (!previous.creditVersion && product.creditRows.some(row => row.text))) {
    copyGroup(merged, product, creditFields);
  }
  item.changedFields = [...new Set([...Object.keys(previous), ...Object.keys(merged)])].filter(key => !isDeepStrictEqual(previous[key], merged[key]));
  return merged;
}

function collisionReport(records, selected) {
  const collisions = [];
  for (const field of ["isbn", "asin"]) {
    const groups = new Map();
    for (const [index, record] of records.entries()) {
      const value = typeof record[field] === "string"
        ? (field === "isbn" ? normalizeIsbn(record.isbn) ?? record.isbn.trim() : record.asin.trim().toUpperCase()) : null;
      if (!value) continue;
      const group = groups.get(value);
      if (group) group.push(index);
      else groups.set(value, [index]);
    }
    for (const [value, indexes] of groups) {
      if (indexes.length > 1 && indexes.some(index => selected.has(index))) {
        collisions.push({ field, value, records: indexes.map(index => identity(records[index])) });
      }
    }
  }
  return collisions;
}

function stageRefresh(records, entries, base) {
  const items = [];
  const selected = new Set();
  const counts = new Map();
  const positions = new Map();
  for (const entry of entries.filter(validEntry)) {
    const key = keyFor(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const [index, record] of records.entries()) {
    if (typeof record?.link !== "string") continue;
    const key = keyFor(record);
    if (!counts.has(key)) continue;
    positions.set(key, positions.has(key) ? -1 : index);
  }
  for (const [manifestIndex, entry] of entries.entries()) {
    const item = { manifestIndex, ...entry && identity(entry), status: "failed" };
    items.push(item);
    if (!validEntry(entry)) {
      item.reason = "invalid_manifest_entry";
      continue;
    }
    const key = keyFor(entry);
    const position = positions.get(key);
    if (counts.get(key) > 1 || position === -1 || position === undefined) {
      item.reason = counts.get(key) > 1 ? "duplicate_manifest_identity" : position === -1 ? "duplicate_dataset_identity" : "identity_not_found";
      continue;
    }

    const previous = records[position];
    const sourceUrl = entry.wayback_link ?? entry.link;
    const options = { sourceUrl, archived: Boolean(entry.wayback_link) };
    let html, result;
    try {
      html = readCapture(base, entry.html);
      result = extractProduct(html, options);
    } catch (error) {
      item.reason = error.code === "ENOENT" ? "missing_product_capture" : "product_capture_failed";
      item.detail = error.message;
      continue;
    }
    item.coverage = result.report;
    const expected = originalIdentity(entry.link);
    const matchingPage = result.pageUrls.length > 0 && result.pageUrls.every(url => originalIdentity(url) === expected);
    const repeatedTitle = previous.rawtitle && previous.rawtitle.replace(/\s+/g, " ").trim() === result.product.rawtitle;
    const matchingSku = previous.sku && previous.sku === result.product.sku;
    if (!result.product.title) item.reason = "missing_product_title";
    else if (originalIdentity(result.product.link) !== expected || (result.pageUrls.length && !matchingPage)
        || (previous.sku && result.product.sku && !matchingSku)
        || (previous.partNumber && result.product.partNumber && previous.partNumber !== result.product.partNumber)) item.reason = "capture_identity_conflict";
    else if (!matchingPage && !matchingSku && !repeatedTitle) item.reason = "capture_identity_unverified";
    if (item.reason) continue;

    if (entry.credits) {
      if (entry.credits.url !== result.creditsUrl) {
        item.captureIssues = ["linked_credit_url_mismatch"];
      } else {
        try {
          const creditsHtml = readCapture(base, entry.credits.html);
          const enriched = extractProduct(html, { ...options, creditsHtml });
          const expectedCredits = originalIdentity(originalUrl(result.creditsUrl));
          if (!enriched.linkedPageUrls.length) {
            item.captureIssues = ["linked_credit_capture_identity_unverified"];
          } else if (enriched.linkedPageUrls.some(url => originalIdentity(url) !== expectedCredits)) {
            item.captureIssues = ["linked_credit_capture_identity_conflict"];
          } else {
            result = enriched;
            item.coverage = result.report;
          }
        } catch (error) {
          item.captureIssues = [error.code === "ENOENT" ? "missing_linked_credit_capture" : "linked_credit_capture_failed"];
        }
      }
    }
    if (item.captureIssues) item.coverage.issues.push({ field: "credits", reason: item.captureIssues[0] });
    records[position] = mergeProduct(previous, result.product, item.coverage, item);
    item.status = item.changedFields.length ? "changed" : "unchanged";
    selected.add(position);
  }
  return { items, identifierCollisions: collisionReport(records, selected) };
}

function run(args) {
  const [datasetArg, manifestArg, flag] = args;
  if (!datasetArg || !manifestArg || args.length > 3 || (flag && flag !== "--apply")) {
    throw new Error("Usage: node refresh-local.js DATASET.json MANIFEST.json [--apply]");
  }
  const apply = flag === "--apply";
  const dataset = path.resolve(datasetArg);
  const manifest = path.resolve(manifestArg);
  const stats = fs.lstatSync(dataset);
  if (!stats.isFile()) throw new Error("The dataset must be a regular file, not a symbolic link");
  const entries = JSON.parse(fs.readFileSync(manifest, "utf8"));
  if (!Array.isArray(entries) || !entries.length) throw new Error("The manifest must be a nonempty JSON array");

  const lock = `${dataset}.refresh.lock`;
  const lockFd = apply ? fs.openSync(lock, "wx", 0o600) : undefined;
  try {
    const original = fs.readFileSync(dataset, "utf8");
    const records = JSON.parse(original);
    if (!Array.isArray(records)) throw new Error("The dataset must be a JSON array");
    const { items, identifierCollisions } = stageRefresh(records, entries, path.dirname(manifest));
    const counts = { changed: 0, unchanged: 0, failed: 0, unavailableCredits: 0, partialCredits: 0, rowsForReview: 0 };
    for (const item of items) {
      counts[item.status]++;
      if (item.coverage?.creditStatus === "unavailable") counts.unavailableCredits++;
      if (item.coverage?.creditStatus === "partial") counts.partialCredits++;
      counts.rowsForReview += item.coverage?.reviewRows ?? 0;
    }
    const written = apply && counts.changed > 0;
    if (written) {
      const next = `${dataset}.${randomUUID()}.tmp`;
      try {
        fs.writeFileSync(next, `${JSON.stringify(records, null, 2)}\n`, { flag: "wx", mode: stats.mode & 0o777 });
        if (fs.readFileSync(dataset, "utf8") !== original) throw new Error("The dataset changed during refresh; no updates were written");
        fs.renameSync(next, dataset);
      } finally {
        fs.rmSync(next, { force: true });
      }
    }
    console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", written, counts, items, identifierCollisions }, null, 2));
    if (counts.failed || items.some(item => item.captureIssues?.length)) process.exitCode = 2;
  } finally {
    if (lockFd !== undefined) {
      fs.closeSync(lockFd);
      fs.unlinkSync(lock);
    }
  }
}

try {
  run(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
