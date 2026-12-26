import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { archiveCatalogItems, extractProduct, normalizeIsbn } from "../product.js";

const liveUrl = "https://example.test/the-glass-harbor.html";
const replay = "https://web.archive.org/web/20140102030405";
const archiveUrl = `${replay}/http://example.test/honor-2.aspx`;
const fixture = name => fs.readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");
const live = html => extractProduct(html, { sourceUrl: liveUrl });
const archived = (html, creditsHtml) => extractProduct(html, { sourceUrl: archiveUrl, archived: true, creditsHtml });

const starring = value => live(`<h1 class="episode-name">Test</h1><div class="additional-attributes-wrapper">
  <div class="attribute"><div class="attribute-label">Starring</div><div class="attribute-value">${value}</div></div></div>`).product;
const credit = (row, role, name, attributes) => ({ row, role, name, ...attributes });

test("modern source order, all job tokens, multi-role credits and legacy cast", () => {
  const { product, report } = live(fixture("product.html"));
  assert.equal(product.creditVersion, 1);
  assert.deepEqual(product.creditRows.map(row => row.label), ["Director", "Starring", "Book Adapted for GraphicAudio by", "Dialogue Editors",
    "Sound Designers", "Original Theme Music", "Additional Original Music", "Cover Illustrator", "Producers", "Executive Producers", "Recording Room", "Starring"]);
  assert.match(product.creditRows[1].text, /Sam Reid as Ira, Vela and Snow\. Also with Cat West, Quinn Stone and Mina Hale/);
  assert.equal(product.creditRows[10].text, "The Warehouse");
  assert.deepEqual(product.credits, [
    credit(0, "director", "Alex Grey"), credit(1, "performer", "Alex Grey", { characters: ["Nyx"], narrator: true }),
    credit(1, "performer", "Jo Park", { characters: ["Rain", "Wind"] }), credit(1, "performer", "Sam Reid", { characters: ["Ira", "Vela", "Snow"] }),
    credit(1, "performer", "Cat West"), credit(1, "performer", "Quinn Stone"),
    credit(1, "performer", "Mina Hale", { characters: ["The Narrator", "Bell"], narrator: true }),
    credit(2, "adapter", "Alex Grey"), credit(3, "dialogue_editor", "The Night & Day Workshop"), credit(3, "dialogue_editor", "Ari East"),
    credit(4, "sound_designer", "Lea Holt"), credit(5, "theme_music", "Bea Yu"), credit(6, "music", "Bea Yu"),
    credit(7, "cover_illustrator", "Uma Blake"), credit(8, "producer", "Alex Grey"), credit(9, "executive_producer", "Eli Banks"),
    credit(11, "performer", "Mira Lane", { characters: ["Lantern"] }),
  ]);
  assert.deepEqual(product.cast, ["Alex Grey", "Nyx", "Rain", "Sam Reid", "Ira", "Vela", "Snow", "Cat West", "Mina Hale", "The Night & Day Workshop", "Bea Yu"]);
  assert.deepEqual(product.creditReview, [{ row: 10, reason: "unknown_label" }, { row: 11, reason: "ambiguous_character_list" }]);
  assert.equal(report.creditRows, 12);
  assert.equal(report.credits, 17);
  assert.equal(report.reviewRows, 2);
  assert.equal(report.creditStatus, "partial");
  assert.deepEqual(report.missing, []);

  assert.equal(product.title, "The Glass Harbor");
  assert.equal(product.seriesPosition, "3.1");
  assert.equal(product.episodeNumber, 3.1);
  assert.equal(product.episodeCode, null);
  assert.equal(product.episodePart, "2");
  assert.equal(product.totalParts, "3");
  assert.equal(product.partNumber, 2);
  assert.equal(product.partCount, 3);
  assert.equal(product.releaseDateLocal, "2024-01-01");
  assert.equal(product.releaseDate, "2024-01-01T00:00:00.000Z");
  assert.equal(product.isbn, "9790000000018");
  assert.deepEqual(product.isbnSource, { type: "product_page", url: liveUrl });
  assert.equal(product.asin, undefined);
  assert.equal(product.sku, "HARBOR0312");
  assert.equal(product.runningTimeText, "4 Hours");
  assert.equal(product.contentRating, "Ages 16+");
  assert.equal(product.cover, "https://example.test/images/harbor-2.jpg");
});

test("missing and malformed source signals cannot invent parts, dates, narrators or character associations", () => {
  const { product, report } = live(`<div class="episode-name">3.10 : First Light: Second Light (4 of 3)</div>
    <div class="product-releasedate">Release Date: Feb 29, 2023</div><div class="product-isbn">ISBN: 9790000000011</div>`);
  assert.equal(product.seriesPosition, "3.10");
  assert.equal(product.title, "First Light: Second Light (4 of 3)");
  assert.equal(product.partNumber, undefined);
  assert.equal(product.partCount, undefined);
  assert.equal(product.releaseDateLocal, undefined);
  assert.equal(product.releaseDate, null);
  assert.equal(product.isbn, null);
  assert.deepEqual(report.issues.map(issue => issue.reason), ["invalid_identifier", "invalid_calendar_date", "invalid_part_marker"]);
  assert.equal(product.creditStatus, "unavailable");
  assert.deepEqual(product.credits, []);
  assert.equal(live(`<div class="episode-name">4 : First Light (2 of 3)</div>`).product.episodeCode, "4.2");
  assert.equal(live(`<div class="episode-name">4 : First Light</div>`).product.partNumber, undefined);
  assert.equal(live(`<div class="episode-name">Book (2 of 3): Going Home</div>`).product.title, "Book: Going Home");
  assert.equal(normalizeIsbn("0-8044-2957-X"), "080442957X");

  const missingBoundary = starring("Alex Grey as Nyx Jo Park as Rain");
  assert.deepEqual(missingBoundary.credits, []);
  assert.deepEqual(missingBoundary.creditReview, [{ row: 0, reason: "ambiguous_pairing" }]);
  const ambiguousWith = starring("Alex Grey as A Dragon with Wings");
  assert.deepEqual(ambiguousWith.credits, []);
  assert.deepEqual(ambiguousWith.creditReview, [{ row: 0, reason: "ambiguous_with_clause" }]);
  const joint = starring("Narrated by Ale Yu and Bea Yu<br>Also with Casey Stone");
  assert.deepEqual(joint.credits, [credit(0, "performer", "Ale Yu", { narrator: true }), credit(0, "performer", "Bea Yu", { narrator: true }), credit(0, "performer", "Casey Stone")]);
  const taggedRoles = starring(`Alex Grey as <a class="credit" href="?role=a">Salt, Wind and Rain</a> and <span>The Caller</span>`);
  assert.deepEqual(taggedRoles.credits, [credit(0, "performer", "Alex Grey", { characters: ["Salt, Wind and Rain", "The Caller"] })]);
});

test("archive table preserves rows and historical cast projection separately", () => {
  const { product, report } = archived(`<div class="episode-name">2 : Dusklight (2 of 2)</div>
    <table id="product-attribute-specs-table">
      <tr><th>Format</th><td>Download</td></tr>
      <tr><th>Starring</th><td>Jo Park as Rain and Wind, Alex Grey as The Narrator</td></tr>
      <tr><td class="label">Director</td><td>Jo Park</td></tr>
      <tr><th>Unlisted job</th><td>Sol Fern</td></tr>
    </table>`);
  assert.deepEqual(product.cast, ["Jo Park as Rain", "Wind", "Alex Grey as The Narrator"]);
  assert.deepEqual(product.credits, [credit(0, "performer", "Jo Park", { characters: ["Rain", "Wind"] }),
    credit(0, "performer", "Alex Grey", { characters: ["The Narrator"], narrator: true }), credit(1, "director", "Jo Park")]);
  assert.equal(product.partNumber, 2);
  assert.equal(product.episodeCode, "2.2");
  assert.equal(product.cover, null);
  assert.equal(report.creditStatus, "partial");
  assert.deepEqual(report.creditReview, [{ row: 2, reason: "unknown_label" }]);
  const unlabelled = archived(`<div class="episode-name">Dusklight</div><table id="product-attribute-specs-table">
    <tr><th>Format</th><td>Download</td></tr><tr><td>Jo Park as Rain</td></tr></table>`).product;
  assert.deepEqual(unlabelled.cast, ["Jo Park as Rain"]);
  assert.deepEqual(unlabelled.credits, []);
  assert.deepEqual(unlabelled.creditRows, [{ label: "", text: "Jo Park as Rain" }]);
});

test("archive linked credit capture handles inline markup, named parts and missing auxiliary input", () => {
  const input = fixture("archive-product.html");
  const missing = archived(input);
  assert.equal(missing.product.creditStatus, "unavailable");
  assert.deepEqual(missing.report.issues, [{ field: "credits", reason: "linked_capture_missing" }]);
  assert.equal(missing.creditsUrl, `${replay}/http://example.test/credits-honor.aspx`);
  const { product, report } = archived(input, fixture("archive-credits.html"));
  assert.equal(product.link, "http://example.test/honor-2.aspx");
  assert.equal(product.wayback_link, archiveUrl);
  assert.equal(product.title, "Honor - No More Secrets");
  assert.equal(product.seriesPosition, undefined);
  assert.equal(product.partNumber, 2);
  assert.equal(product.partCount, 3);
  assert.equal(product.releaseDateLocal, "2012-03-04");
  assert.equal(product.isbn, "0306406152");
  assert.equal(product.cover, null);
  assert.deepEqual(product.cast, ["Alex Grey as Marker", "Echo"]);
  assert.equal(product.description, "The second story.");
  assert.equal(product.creditsSourceUrl, missing.creditsUrl);
  assert.deepEqual(product.credits, [credit(0, "performer", "Alex Grey", { characters: ["Marker", "Echo"] }),
    credit(0, "performer", "Jo Park", { characters: ["Rain", "Frost"] }), credit(1, "director", "Alex Grey")]);
  assert.deepEqual(report.creditReview, [{ row: 2, reason: "unknown_label" }]);
});

test("archive catalog keeps a cover attached to its own product", () => {
  const rows = archiveCatalogItems(`<div class="wrapper"><ul class="products-grid">
    <li class="item"><a href="/first.html">First</a></li>
    <li class="item"><a href="/second.html"><img src="/second.jpg"></a></li>
    <li class="item"><a href="/missing.html"><img src="/undefined"></a></li>
  </ul></div>`, `${replay}/http://example.test/catalog.html`);
  assert.deepEqual(rows, [
    { url: `${replay}/http://example.test/first.html`, cover: null },
    { url: `${replay}/http://example.test/second.html`, cover: `${replay}im_/http://example.test/second.jpg` },
    { url: `${replay}/http://example.test/missing.html`, cover: null },
  ]);
});
