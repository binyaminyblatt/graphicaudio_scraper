import fs from "fs";
import { lookupAsinByIsbn } from "./audibleAsin.js";

const resultsFile = "./results.json";

async function backfillMissingAsins() {
  if (!fs.existsSync(resultsFile)) {
    console.log(`⚠️ ${resultsFile} not found, nothing to backfill.`);
    return;
  }

  const results = JSON.parse(fs.readFileSync(resultsFile, "utf8"));
  const missing = results.filter((r) => r.isbn && !r.asin);

  if (missing.length === 0) {
    console.log("✅ All entries with an ISBN already have an ASIN.");
    return;
  }

  console.log(`🔎 Checking Audible for ${missing.length} entries missing ASIN...`);
  let updated = 0;
  const concurrency = 5;

  for (let i = 0; i < missing.length; i += concurrency) {
    const batch = missing.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (entry) => {
        const asin = await lookupAsinByIsbn(entry.isbn);
        if (asin) {
          entry.asin = asin;
          entry.asinSource = { type: "isbn_lookup", isbn: entry.isbn, provider: "audible" };
          updated++;
          console.log(`   ✅ Found ASIN ${asin} for ${entry.title} (${entry.isbn})`);
        }
      })
    );
  }

  if (updated > 0) {
    fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
    console.log(`💾 Backfilled ${updated} ASINs in ${resultsFile}`);
  } else {
    console.log("ℹ️ No new ASINs found during backfill.");
  }
}

backfillMissingAsins();
