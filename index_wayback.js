import "win-ca";
import axios from "axios";
import { archiveCatalogItems, extractProduct, originalUrl } from "./product.js";
import fs from "fs";
import https from "https";

const urlsFile = "./wayback_urls.json";
const resultsFile = "./wayback_results.json";
const catalogUrls = [
  "https://web.archive.org/web/20160330095611/http://www.graphicaudio.net/our-productions/series/stony-man.html",
  "https://web.archive.org/web/20150924164152/http://www.graphicaudio.net/our-productions/series/stony-man.html",
  "https://web.archive.org/web/20141021082059/http://www.graphicaudio.net/our-productions/series/stony-man.html",
  "https://web.archive.org/web/20170516122208/http://www.graphicaudio.net/our-productions/series/dc-comics.html",
  "https://web.archive.org/web/20170629201734/http://www.graphicaudio.net/our-productions/series/dc-comics.html",
  "https://web.archive.org/web/20170617171221/http://www.graphicaudio.net/our-productions/series/dc-comics.html",
  "https://web.archive.org/web/20190131215209/https://www.graphicaudio.net/our-productions/series/dc-comics.html",
  "https://web.archive.org/web/20190722173511/https://www.graphicaudio.net/our-productions/series/dc-comics.html",
  "https://web.archive.org/web/20160316170752/http://www.graphicaudio.net/our-productions/series/marvel.html",
  "https://web.archive.org/web/20190718231003/https://www.graphicaudio.net/our-productions/series/marvel.html",
  "https://web.archive.org/web/20160316152405/https://www.graphicaudio.net/our-productions/series/marvel.html",
  "https://web.archive.org/web/20160316170752/https://www.graphicaudio.net/our-productions/series/marvel.html",
  "https://web.archive.org/web/20150109020426/http://www.graphicaudio.net/our-productions/genres/western/great-american-westerns-western.html",
  "http://web.archive.org/web/20160316133514/http://www.graphicaudio.net/our-productions/authors/a-e/don-pendleton.html",
  "https://web.archive.org/web/20140720100944/http://www.graphicaudio.net/our-productions/authors/a-e/don-pendleton.html",
  "https://web.archive.org/web/20191217052259/http://www.graphicaudio.net/our-productions/authors/a-e/don-pendleton.html",
  "https://web.archive.org/web/20211118235432/http://www.graphicaudio.net/our-productions/authors/a-e/don-pendleton.html",

];
const singleProductUrls = [
  ["https://web.archive.org/web/20170216010540/http://www.graphicaudio.net/peacer-unmasked.html", {"cover": "https://web.archive.org/web/20170422213306im_/http://www.graphicaudio.net/media/catalog/product/cache/1/small_image/265x/9df78eab33525d08d6e5fb8d27136e95/p/e/peacer00.jpg"}],
  ["https://web.archive.org/web/20100731052852/http://www.graphicaudio.net/p-34-snakes-on-a-plane-the-audiobook.aspx", {"cover": "https://pictures.abebooks.com/isbn/9781599501666-us-300._FMwebp_.jpg"}],
  ["https://web.archive.org/web/20111204222223/http://www.graphicaudio.net/p-594-dc-universe-last-sons.aspx", {}],
  ['https://web.archive.org/web/20190103150850/https://www.graphicaudio.net/marvel-avengers-vs-x-men.html', {}],
  ['https://web.archive.org/web/20170827083618/http://www.graphicaudio.net/captain-america-dark-designs.html', {}],
  ['https://web.archive.org/web/20170723063828/http://www.graphicaudio.net/daredevil-the-man-without-fear.html', {}],
  ['https://web.archive.org/web/20170913045438/http://www.graphicaudio.net/dr-strange-the-fate-of-dreams.html', {}],
  ['https://web.archive.org/web/20170913045414/http://www.graphicaudio.net/planet-hulk.html', {}],
  ['https://web.archive.org/web/20170913045449/http://www.graphicaudio.net/the-ultimates-against-all-enemies.html', {}],
  ['https://web.archive.org/web/20170915025824/http://www.graphicaudio.net/the-ultimates-tomorrow-men.html', {}],
];

/** Scrape a single product page */
async function scrapeProduct(url, coverFallback = null) {
  const { data: html } = await safeGet(url);
  const options = { sourceUrl: url, archived: true, coverFallback };
  const extracted = extractProduct(html, options);
  if (!extracted.needsLinkedCredits) return extracted.product;
  try {
    const { data: creditsHtml } = await safeGet(extracted.creditsUrl);
    return extractProduct(html, { ...options, creditsHtml }).product;
  } catch (err) {
    console.warn(`Missing archive credits for ${url}: ${err.message}`);
    return extracted.product;
  }
}

const httpsAgent = new https.Agent({
  keepAlive: true,
  rejectUnauthorized: false,
});

const baseConfig = {
  httpsAgent,
  maxRedirects: 10,
  timeout: 15000,
  validateStatus: null,
  headers: {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Connection": "keep-alive",
  },
};

const secureClient = axios.create(baseConfig);

const insecureClient = axios.create({
  ...baseConfig,
  httpsAgent: new https.Agent({
    keepAlive: true,
    rejectUnauthorized: false,
  }),
});

async function safeGet(url, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await secureClient.get(url);

      // Retry on bad HTTP responses
      if (res.status >= 500 || res.status === 429) {
        throw new Error(`HTTP ${res.status}`);
      }

      return res;

    } catch (err) {
      const code = err.code || "";

      // Retry with insecure client if TLS issue
      if (code === "SELF_SIGNED_CERT_IN_CHAIN") {
        console.warn(`⚠️ TLS issue, retrying insecurely: ${url}`);
        return await insecureClient.get(url);
      }

      const isRetryable =
        code === "ECONNRESET" ||
        code === "ETIMEDOUT" ||
        code === "EAI_AGAIN" ||
        err.message.includes("socket hang up") ||
        err.message.includes("timeout");

      if (attempt === retries || !isRetryable) {
        throw err;
      }

      const delay = 2000 * attempt;
      console.warn(`⚠️ Attempt ${attempt} failed (${code || err.message}) → retrying in ${delay}ms`);

      await new Promise(res => setTimeout(res, delay));
    }
  }
}

/** Keep each catalog item and its optional image together. */
async function getCatalogItems(catalogUrl) {
  const { data: html } = await safeGet(catalogUrl);
  const items = archiveCatalogItems(html, catalogUrl);
  fs.writeFileSync(urlsFile, JSON.stringify(items.map(item => item.url), null, 2));
  return items;
}

function resumeKey(link) {
  return link?.replace(/^https?:\/\//, "").replace("graphicaudiointernational.net", "graphicaudio.net");
}

function isDuplicate(url, scrapedUrls) {
  return scrapedUrls.has(resumeKey(originalUrl(url)));
}




/** Main scraper */
async function scrapeAll() {
  // Keep results across all catalogs
  let results = [];
  let scrapedUrls = new Set();

  // Load existing results if any
  if (fs.existsSync(resultsFile)) {
    results = JSON.parse(fs.readFileSync(resultsFile));
    scrapedUrls = new Set(
      results.map(r => resumeKey(r.link))
    );
    console.log(`🔄 Resuming: already scraped ${scrapedUrls.size} products`);
  } else {
    console.log("🚀 Starting fresh scrape...");
    fs.writeFileSync(resultsFile, JSON.stringify([], null, 2));
  }
  for (const catalogUrl of catalogUrls) {
    const items = await getCatalogItems(catalogUrl);

    for (const { url, cover } of items) {
      if (isDuplicate(url, scrapedUrls)) {
        console.log(`⏩ Skipping: ${url}`);
        continue;
      }
      console.log(`➡️ Scraping: ${url}`);
      try {
        const product = await scrapeProduct(url, cover);

        if (!product.title) {
          console.error(`❌ Missing title for ${url}, skipping...`);
          continue;
        }
        // if (!product.cover) {
        //   console.warn(`❌ Missing cover image for ${url}, skipping...`);
        //   continue;
        // }

        results.push(product);
        scrapedUrls.add(resumeKey(product.link));
        fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
        console.log(`💾 Saved: ${url}`);
      } catch (err) {
        if (err.message.includes("404")) {
          console.error(`🚫 404 Not Found: ${url}, skipping... we'll get it next time!`);
          continue;
        }else if (err.message.includes("socket hang up")) {
          console.error(`⚠️ Network error (socket hang up) for ${url}, skipping... we'll get it next time! sleep for a bit to let the server recover`);
          await new Promise(res => setTimeout(res, 5000)); // wait 5s before retrying
          continue;
        }
        console.error(`❌ Failed: ${url} - ${err.message}`);
      }
      await new Promise(res => setTimeout(res, 2000)); // wait 2s between requests
    }
    
  }
  for (const array of singleProductUrls) {
    const [url, overrides] = array; 
    if (isDuplicate(url, scrapedUrls)) {
        console.log(`⏩ Skipping: ${url}`);
        continue;
      }
      console.log(`➡️ Scraping: ${url}`);
      try {
        let product = await scrapeProduct(url);

        if (!product.title) {
          console.error(`❌ Missing title for ${url}, skipping...`);
          continue;
        }
        // if (!product.cover) {
        //   console.warn(`❌ Missing cover image for ${url}, skipping...`);
        //   continue;
        // }
        if (overrides && typeof overrides === "object") {
          product = {
            ...product,
            ...overrides
          };
        }
        results.push(product);
        scrapedUrls.add(resumeKey(product.link));
        fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
        console.log(`💾 Saved: ${url}`);
      } catch (err) {
        if (err.message.includes("404")) {
          console.error(`🚫 404 Not Found: ${url}, skipping... we'll get it next time!`);
          continue;
        }else if (err.message.includes("socket hang up")) {
          console.error(`⚠️ Network error (socket hang up) for ${url}, skipping... we'll get it next time! sleep for a bit to let the server recover`);
          await new Promise(res => setTimeout(res, 5000)); // wait 5s before retrying
          continue;
        }
        console.error(`❌ Failed: ${url} - ${err.message}`);
      }
      // await new Promise(res => setTimeout(res, 2000)); // wait 2s between requests
  }
  console.log(`\n🎉 Done! Total products scraped: ${results.length}`);
}

scrapeAll();
