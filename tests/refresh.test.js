import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../refresh-local.js", import.meta.url));
const fixture = name => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));
const link = "https://example.test/the-glass-harbor.html";
const archived = { link: "http://example.test/honor-2.aspx", wayback_link: "https://web.archive.org/web/20140102030405/http://example.test/honor-2.aspx" };
const creditsUrl = "https://web.archive.org/web/20140102030405/http://example.test/credits-honor.aspx";
const originalTitle = "Episode number 3.1 : The Glass Harbor (2 of 3)";

function harness(t, records) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ga-refresh-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataset = path.join(dir, "catalog.json");
  const manifest = path.join(dir, "manifest.json");
  const write = (location, data) => fs.writeFileSync(location, JSON.stringify(data));
  write(dataset, records);
  const file = () => fs.readFileSync(dataset, "utf8");
  return {
    dir, file, write: records => write(dataset, records), read: () => JSON.parse(file()),
    run(entries, { apply = false, status = 0 } = {}) {
      write(manifest, entries);
      const args = [cli, dataset, manifest, ...(apply ? ["--apply"] : [])];
      const output = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 3000 });
      assert.equal(output.status, status, output.error?.message ?? output.stderr);
      return JSON.parse(output.stdout);
    },
  };
}

test("preview, apply and reapply change only selected records and drop an ISBN-derived ASIN", t => {
  const unrelated = { link: "https://example.test/preceding.html", isbn: "0306406152", asin: "B000000001", cast: ["Unstructured"], other: { keep: true } };
  const failed = { link: "https://example.test/failed.html", rawtitle: "Unavailable product", cast: ["Old cast"] };
  const collision = { link: "https://example.test/other-edition.html", isbn: "9790000000018", cast: [] };
  const h = harness(t, [unrelated, { link, rawtitle: originalTitle, isbn: unrelated.isbn, asin: unrelated.asin,
    asinSource: { type: "isbn_lookup", isbn: unrelated.isbn, provider: "audible" },
    cast: ["Legacy token"], releaseDate: "2023-12-31T22:00:00.000Z", custom: { keep: [1, 2] } }, failed, collision]);
  const entries = [{ link, html: fixture("product.html") }, { link: failed.link, html: "missing.html" },
    { link: "https://example.test/not-a-record.html", html: fixture("product.html") }];
  const before = h.file();
  const preview = h.run(entries, { status: 2 });
  assert.equal(h.file(), before);
  assert.equal(preview.written, false);
  assert.deepEqual(preview.counts, { changed: 1, unchanged: 0, failed: 2, unavailableCredits: 0, partialCredits: 1, rowsForReview: 2 });
  assert.equal(preview.items[0].asinInvalidated, true);
  assert.equal(preview.items[1].reason, "missing_product_capture");
  assert.equal(preview.items[2].reason, "identity_not_found");
  assert.deepEqual(preview.identifierCollisions, [{ field: "isbn", value: "9790000000018", records: [{ link }, { link: collision.link }] }]);

  const applied = h.run(entries, { apply: true, status: 2 });
  assert.equal(applied.written, true);
  assert.deepEqual(applied.items, preview.items);
  const [previousEdition, updated, untouchedFailure, secondEdition] = h.read();
  assert.deepEqual(previousEdition, unrelated);
  assert.deepEqual(untouchedFailure, failed);
  assert.deepEqual(secondEdition, collision);
  assert.equal(updated.asin, undefined);
  assert.equal(updated.isbn, "9790000000018");
  assert.equal(updated.releaseDate, "2024-01-01T00:00:00.000Z");
  assert.deepEqual(updated.custom, { keep: [1, 2] });
  assert.equal(updated.partNumber, 2);
  assert.equal(updated.creditStatus, "partial");
  const after = h.file();
  const again = h.run(entries, { apply: true, status: 2 });
  assert.equal(again.written, false);
  assert.equal(again.items[0].status, "unchanged");
  assert.equal(h.file(), after);

  const partial = path.join(h.dir, "partial.html");
  fs.writeFileSync(partial, `<link rel="canonical" href="${link}"><h1 class="episode-name">${originalTitle}</h1>
    <div class="product-releasedate">Release Date: Feb 30, 2024</div><div class="product-genre">Genre: Adventure</div>`);
  const refreshed = h.run([{ link, html: "partial.html" }], { apply: true });
  assert.equal(refreshed.items[0].coverage.creditStatus, "unavailable");
  assert.deepEqual(refreshed.items[0].preserved, [{ field: "cast", reason: "no_credit_rows" }, { field: "credits", reason: "no_credit_rows" }]);
  assert.deepEqual(h.read()[1], { ...updated, genre: "Adventure" });
});

test("partial pages cannot erase legacy series or part markers", t => {
  const original = { link, rawtitle: originalTitle, episodeNumber: 3, episodePart: "2", episodeCode: "3.2", totalParts: "3" };
  const h = harness(t, [original]);
  for (const title of ["3 : The Glass Harbor", "The Glass Harbor (2 of 3)"]) {
    fs.writeFileSync(path.join(h.dir, "partial.html"), fs.readFileSync(fixture("product.html"), "utf8").replace(originalTitle, title));
    const result = h.run([{ link, html: "partial.html" }], { apply: true });
    assert.deepEqual(result.items[0].preserved, [{ field: "title", reason: "title_markers_incomplete" }]);
    const [updated] = h.read();
    for (const key of Object.keys(original)) assert.equal(updated[key], original[key]);
  }
});

test("new, equivalent and conflicting ISBNs do not erase manual ASINs", t => {
  for (const isbn of [null, "invalid", "9780804429573", "0306406152"]) {
    const original = { link, rawtitle: originalTitle, isbn, asin: "B000000001" };
    const h = harness(t, [original]);
    fs.writeFileSync(path.join(h.dir, "page.html"), fs.readFileSync(fixture("product.html"), "utf8").replace("979-0-000000-01-8", "080442957X"));
    const report = h.run([{ link, html: "page.html" }], { apply: true });
    assert.equal(h.read()[0].asin, original.asin);
    if (isbn === "0306406152") {
      assert.equal(h.read()[0].isbn, isbn);
      assert.deepEqual(report.items[0].preserved, [{ field: "isbn", reason: "isbn_change_requires_asin_review" }]);
    } else {
      assert.equal(h.read()[0].isbn, "080442957X");
      assert.deepEqual(report.items[0].preserved, []);
    }
  }
});

test("refresh rejects capture identity conflicts and ambiguous or inferred record matches", t => {
  const other = { link: "https://example.test/other.html", cast: ["Keep"] };
  const duplicate = { link: "https://example.test/duplicate.html", cast: ["Keep"] };
  const record = { link, rawtitle: originalTitle, cast: ["Keep"] };
  const archive = { ...archived, cast: ["Keep"] };
  const h = harness(t, [other, duplicate, duplicate, record, archive]);
  const entries = [
    { link: other.link, html: fixture("product.html") },
    { link: duplicate.link, html: fixture("product.html") },
    { link, html: fixture("product.html") }, { link, html: fixture("product.html") },
    { link: archived.link, html: fixture("archive-product.html") },
  ];
  const before = h.file();
  const report = h.run(entries, { apply: true, status: 2 });
  assert.deepEqual(report.items.map(item => item.reason), ["capture_identity_conflict", "duplicate_dataset_identity",
    "duplicate_manifest_identity", "duplicate_manifest_identity", "identity_not_found"]);
  assert.equal(h.file(), before);

  fs.writeFileSync(path.join(h.dir, "unmarked.html"), '<h1 class="episode-name">A different product</h1>');
  const noIdentity = h.run([{ link, html: "unmarked.html" }], { apply: true, status: 2 });
  assert.equal(noIdentity.items[0].reason, "capture_identity_unverified");
  assert.equal(h.file(), before);
});

test("optional archive input can be missing, wrong or safely applied, while retaining a prior cast", t => {
  const unchanged = { link: "https://example.test/same-title.html", title: "Honor", cast: ["Other cast"] };
  const fixtureRecord = { ...archived, rawtitle: "Honor (2 of 3) - No More Secrets", cast: ["Remember this credit"] };
  const h = harness(t, [fixtureRecord, unchanged]);
  const entry = { ...archived, html: fixture("archive-product.html"), credits: { url: creditsUrl, html: "missing.html" } };
  const partial = h.run([entry], { apply: true, status: 2 });
  assert.equal(partial.items[0].coverage.creditStatus, "unavailable");
  assert.deepEqual(partial.items[0].captureIssues, ["missing_linked_credit_capture"]);
  assert.equal(h.read()[0].partNumber, 2);
  assert.deepEqual(h.read()[0].cast, fixtureRecord.cast);
  assert.equal(h.read()[0].creditVersion, undefined);
  assert.deepEqual(h.read()[1], unchanged);

  fs.writeFileSync(path.join(h.dir, "wrong-credits.html"), '<link rel="canonical" href="http://example.test/not-these-credits.html"><p><strong>Starring:</strong> An unrelated cast</p>');
  entry.credits.html = "wrong-credits.html";
  const wrong = h.run([entry], { apply: true, status: 2 });
  assert.deepEqual(wrong.items[0].captureIssues, ["linked_credit_capture_identity_conflict"]);
  assert.equal(wrong.written, false);

  fs.writeFileSync(path.join(h.dir, "no-id.html"), '<p><strong>Starring:</strong> Another actor</p>');
  entry.credits.html = "no-id.html";
  const unverified = h.run([entry], { apply: true, status: 2 });
  assert.deepEqual(unverified.items[0].captureIssues, ["linked_credit_capture_identity_unverified"]);
  assert.equal(unverified.written, false);

  entry.credits.html = fixture("archive-credits.html");
  const applied = h.run([entry], { apply: true });
  assert.equal(applied.items[0].coverage.creditRows, 3);
  assert.equal(applied.items[0].coverage.credits, 3);
  assert.deepEqual(h.read()[0].cast, ["Alex Grey as Marker", "Echo"]);
  assert.equal(h.read()[0].creditsSourceUrl, creditsUrl);
  assert.deepEqual(h.read()[1], unchanged);

  const current = h.file();
  entry.credits.html = "missing.html";
  const later = h.run([entry], { apply: true, status: 2 });
  assert.equal(later.written, false);
  assert.equal(h.file(), current);
});
