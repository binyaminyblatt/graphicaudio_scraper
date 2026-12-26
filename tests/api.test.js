import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { extractProduct } from "../product.js";

const fixture = name => fs.readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");
const legacy = { link: "https://example.test/legacy.html", rawtitle: "7 : Legacy Example", title: "Legacy Example",
  seriesName: "Old Series", episodeCode: "7.1", isbn: "080442957X", asin: "B000000001", cast: ["Legacy Token", "Crew Token"],
  cover: "https://example.test/legacy.jpg" };
const rich = extractProduct(fixture("product.html"), { sourceUrl: "https://example.test/the-glass-harbor.html" }).product;
const archive = extractProduct(fixture("archive-product.html"), { sourceUrl: "https://web.archive.org/web/20140102030405/http://example.test/honor-2.aspx",
  archived: true, creditsHtml: fixture("archive-credits.html") }).product;

function api(t, data = [legacy, rich], archives = [archive]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ga-api-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.copyFileSync(new URL("../index.php", import.meta.url), path.join(root, "index.php"));
  fs.writeFileSync(path.join(root, "cache.json"), JSON.stringify(data));
  fs.writeFileSync(path.join(root, "wayback_cache.json"), JSON.stringify(archives));
  return (uri, mode = "") => {
    const output = spawnSync("php", ["-d", "disable_functions=curl_init", "-d", "date.timezone=America/Adak", "-r", `
      $_SERVER['REQUEST_URI'] = $argv[1];
      $_SERVER['HTTP_HOST'] = 'example.test';
      $_SERVER['REQUEST_METHOD'] = 'GET';
      parse_str(parse_url($argv[1], PHP_URL_QUERY) ?? '', $_GET);
      register_shutdown_function(function () { fwrite(STDERR, (string)(http_response_code() ?: 200)); });
      require 'index.php';
    `, uri], { cwd: root, env: { ...process.env, CACHE_TTL: "3600", AUDIOBOOKSHELF_KEY: "abs", AUDIOBOOKSHELF_NARRATORS: mode,
      LOW_BANDWIDTH_LIMIT_ENABLE: "true", DEBUG: "false" }, encoding: "utf8", timeout: 3000 });
    assert.equal(output.status, 0, output.error?.message ?? output.stderr);
    assert.match(output.stderr, /^\d{3}$/);
    const body = /^[\[{]/.test(output.stdout) ? JSON.parse(output.stdout) : output.stdout;
    return { status: Number(output.stderr), body };
  };
}

test("PHP keeps legacy cast by default and exposes only explicit narration on opt-in", t => {
  const request = api(t);
  const path = "/audiobookshelf/search?query=";
  const old = request(`${path}${legacy.isbn}`).body.matches[0];
  assert.deepEqual(old.narrators, legacy.cast);
  assert.equal(old.narrator, "Legacy Token, Crew Token");
  assert.equal(old.title, "Legacy Example");
  assert.deepEqual(old.series, [{ series: "Old Series", sequence: 7.1 }]);
  const raw = request(`/isbn/${legacy.isbn.toLowerCase()}`);
  assert.equal(raw.status, 200);
  assert.deepEqual(raw.body.cast, legacy.cast);
  assert.equal(raw.body.creditVersion, undefined);

  const absent = request(`${path}${legacy.isbn}`, "explicit").body.matches[0];
  assert.deepEqual(absent.narrators, []);
  assert.equal(absent.narrator, null);
  const currentDefault = request(`${path}${rich.isbn}`).body.matches[0];
  assert.deepEqual(currentDefault.narrators, rich.cast);
  const current = request(`${path}${rich.isbn}`, "explicit").body.matches[0];
  assert.deepEqual(current.narrators, ["Alex Grey", "Mina Hale"]);
  assert.equal(current.narrator, "Alex Grey, Mina Hale");
  assert.equal(current.title, "The Glass Harbor (2 of 3)");
  assert.equal(current.publishedYear, "2024");
  assert.deepEqual(current.series, [{ series: "Harbor Tales", sequence: 3.1 }]);
  const fromArchive = request(`/wayback${path}${archive.isbn}`, "explicit").body.matches[0];
  assert.equal(fromArchive.title, "Honor (2 of 3) - No More Secrets");
  assert.deepEqual(fromArchive.series, [{ series: "Old Tales", sequence: null }]);
  assert.deepEqual(fromArchive.narrators, []);
  assert.equal(fromArchive.publishedYear, "2012");
});

test("PHP uses the first matching record and cover when identifiers collide", t => {
  // The second record has no cover, so it cannot produce the first record's redirect.
  const duplicate = { ...rich, isbn: legacy.isbn, asin: legacy.asin, cover: null };
  const request = api(t, [legacy, duplicate]);
  for (const route of [`/isbn/${legacy.isbn}`, `/asin/${legacy.asin}`]) {
    const found = request(route);
    assert.equal(found.status, 200);
    assert.equal(found.body.link, legacy.link);
    assert.equal(request(`${route}/cover`).status, 302);
  }
  for (const query of [legacy.isbn, legacy.asin]) {
    for (const mode of ["", "explicit"]) {
      const abs = request(`/audiobookshelf/search?query=${query}`, mode);
      assert.equal(abs.status, 200);
      assert.deepEqual(abs.body.matches.map(match => match.url), [legacy.link]);
    }
  }
  const fuzzy = request("/asin/B000000009");
  assert.deepEqual(fuzzy.body.map(match => match.link), [legacy.link, duplicate.link]);
  assert.equal(request("/asin/B000000009/cover").status, 404);
});

test("explicit narration skips held rows, missing source rows and unavailable evidence", t => {
  const clearRow = rich.creditRows.length;
  const held = {
    ...rich,
    creditRows: [...rich.creditRows, { label: "Narrator", text: "Cora Hale" }],
    credits: [...rich.credits,
      { row: clearRow, role: "performer", name: "Cora Hale", narrator: true },
      { row: clearRow + 1, role: "performer", name: "Unbacked Name", narrator: true }],
    creditReview: [...rich.creditReview, { row: 1, reason: "ambiguous_pairing" }],
  };
  const unavailable = { ...held, isbn: null, asin: "B000000002", creditReview: [], creditStatus: "unavailable" };
  const request = api(t, [held, unavailable]);
  const query = "/audiobookshelf/search?query=";
  assert.deepEqual(request(`${query}${rich.isbn}`).body.matches[0].narrators, rich.cast);
  const partial = request(`${query}${rich.isbn}`, "explicit").body.matches[0];
  assert.deepEqual(partial.narrators, ["Cora Hale"]);
  assert.equal(partial.narrator, "Cora Hale");
  const missing = request(`${query}${unavailable.asin}`, "explicit").body.matches[0];
  assert.deepEqual(missing.narrators, []);
  assert.equal(missing.narrator, null);
});
