import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { archiveCatalogItems, extractProduct, loadArchivedProduct, normalizeIsbn } from "../product.js";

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
  assert.equal(product.episodeNumber, null);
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

test("legacy inline series prefixes preserve titles, ordinals and parts without treating years as ordinals", () => {
  const cases = [
    ["Brush Country 1: Barbed Wire", "Stand-Alone Title", "Barbed Wire", "1", 1, "1.1", undefined],
    ["Hawk and Fisher 2: Winner Takes All (2 of 3)", "Forest Kingdom Saga", "Winner Takes All", "2", 2, "2.2", 2],
    ["Ms. Marvel Volume 3: Turn the Tide", "Unrelated Label", "Turn the Tide", "3", 3, "3.1", undefined],
    ["Harbor Tales: Open Water 4: Low Tide", "Harbor Tales: Open Water", "Low Tide", "4", 4, "4.1", undefined],
    ["Episode number 003 : Spring Tide", "Harbor Tales", "Spring Tide", "003", 3, "3.1", undefined],
    ["Harbor Tales 3.10: High Tide (3 of 4)", "Alternate Label", "High Tide", "3.10", null, null, 3],
    ["Harbor Tales 3.00000000000000001: High Tide", "Alternate Label", "High Tide", "3.00000000000000001", null, "3.00000000000000001", undefined],
    ["The Year 2024: The Turning", "Stand-Alone Title", "The Year 2024: The Turning", undefined, null, null, undefined],
    ["1984: A Novel", "Stand-Alone Title", "1984: A Novel", undefined, null, null, undefined],
  ];
  for (const [rawtitle, seriesName, title, seriesPosition, episodeNumber, episodeCode, partNumber] of cases) {
    const { product } = live(`<div class="series-name">${seriesName}</div><div class="episode-name">${rawtitle}</div>`);
    assert.deepEqual(
      [product.rawtitle, product.seriesName, product.title, product.seriesPosition, product.episodeNumber, product.episodeCode, product.partNumber],
      [rawtitle, seriesName, title, seriesPosition, episodeNumber, episodeCode, partNumber], rawtitle,
    );
  }
});

test("indented ISBN labels retain the valid product identifier", () => {
  assert.equal(normalizeIsbn("\n  ISBN #: 979-0-000000-01-8\n"), "9790000000018");
  const { product, report } = live(`<div class="episode-name">High Tide</div>
    <div class="product-isbn"><span aria-hidden="true">
      ISBN #: 979-0-000000-01-8
    </span><span class="screen-readers-only">ISBN #: 9 7 9 0 0 0 0 0 0 0 0 1 8</span></div>`);
  assert.equal(product.isbn, "9790000000018");
  assert.deepEqual(product.isbnSource, { type: "product_page", url: liveUrl });
  assert.deepEqual(report.issues, []);
});

test("explicit narration applies to all pairs within the narrated clause, not the following cast", () => {
  const lineup = `<a href="?actor=alex">Alex Grey</a> as Nyx, <a href="?actor=bea">Bea Yu</a> as Bell with Jo Park as Rain and Wind`;
  const expected = [credit(0, "performer", "Alex Grey", { characters: ["Nyx"], narrator: true }),
    credit(0, "performer", "Bea Yu", { characters: ["Bell"], narrator: true }),
    credit(0, "performer", "Jo Park", { characters: ["Rain", "Wind"] })];
  const inline = starring(`Narrated by ${lineup}`);
  assert.deepEqual(inline.credits, expected);
  assert.deepEqual(inline.creditReview, []);
  const labelled = live(`<h1 class="episode-name">Test</h1><div class="additional-attributes-wrapper">
    <div class="attribute"><span class="attribute-label">Narrated by</span><div class="attribute-value">${lineup}</div></div></div>`).product;
  assert.deepEqual(labelled.credits, expected);
  assert.deepEqual(labelled.creditReview, []);
});

test("sentence introductions and Oxford commas separate roles from the supporting cast", () => {
  const tag = name => `<a class="credit">${name}</a>`;
  const row = `Narrated by ${tag("Jo Park")} as ${tag("Rain")}. Featuring ${tag("Sol Yu")} as ${tag("Cloud")}, and ${tag("Lin Grey")} as ${tag("Mist")}`;
  for (const cue of [". With additional performances by", ". With Additional performances by", ". Also with", ". With", "; with"]) {
    const output = starring(`${row}${cue} ${tag("A. May")}, ${tag("Kit East")}, and ${tag("J. West Jr.")}.`);
    assert.deepEqual(output.creditReview, []);
    assert.deepEqual(output.credits, [
      credit(0, "performer", "Jo Park", { characters: ["Rain"], narrator: true }),
      credit(0, "performer", "Sol Yu", { characters: ["Cloud"] }),
      credit(0, "performer", "Lin Grey", { characters: ["Mist"] }),
      credit(0, "performer", "A. May"), credit(0, "performer", "Kit East"), credit(0, "performer", "J. West Jr."),
    ]);
    assert.deepEqual(output.cast, ["Jo Park", "Rain", "Sol Yu", "Cloud", "Lin Grey", "Mist", "A. May", "Kit East", "J. West Jr."]);
  }
  const multiple = starring("Narrated by Lee as Rain, Wind, and Snow, and Kim as Bell. Featuring Ari as Storm");
  assert.deepEqual(multiple.creditReview, []);
  assert.deepEqual(multiple.credits[0].characters, ["Rain", "Wind", "Snow"]);
  assert.equal(multiple.credits[1].narrator, true);
  assert.equal(multiple.credits[2].narrator, undefined);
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

test("archive table credits do not require the linked capture", async () => {
  const html = `<div class="episode-name">2 : Dusklight</div><table id="product-attribute-specs-table">
    <tr><th>Format</th><td>Download</td></tr><tr><th>Starring</th><td>Jo Park as Rain</td></tr></table>
    <a href="/credits-honor.aspx" title="Cast and Production Credits">Credit details</a>`;
  const { product, report, needsLinkedCredits } = archived(html);
  assert.equal(needsLinkedCredits, false);
  assert.equal(report.creditStatus, "observed");
  assert.deepEqual(report.issues, []);
  assert.deepEqual(product.cast, ["Jo Park as Rain"]);
  const loaded = await loadArchivedProduct(archiveUrl, async url => {
    assert.equal(url, archiveUrl);
    return { data: html };
  });
  assert.deepEqual(loaded.credits, [credit(0, "performer", "Jo Park", { characters: ["Rain"] })]);
  const withUnusableOptional = archived(html, "<p>No credits in this capture.</p>");
  assert.equal(withUnusableOptional.report.creditStatus, "observed");
  assert.deepEqual(withUnusableOptional.report.issues, []);
});

test("a transient required archive credit failure rejects the load and allows a later success", async () => {
  const html = fixture("archive-product.html");
  const creditsUrl = `${replay}/http://example.test/credits-honor.aspx`;
  const failure = new Error("HTTP 503");
  let creditLoads = 0;
  const get = async url => {
    if (url === archiveUrl) return { data: html };
    assert.equal(url, creditsUrl);
    if (creditLoads++ === 0) throw failure;
    return { data: fixture("archive-credits.html") };
  };
  await assert.rejects(loadArchivedProduct(archiveUrl, get), error => error === failure);
  const product = await loadArchivedProduct(archiveUrl, get);
  assert.equal(product.creditsSourceUrl, creditsUrl);
  assert.deepEqual(product.credits.map(({ name }) => name), ["Alex Grey", "Jo Park", "Alex Grey"]);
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
