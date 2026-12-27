import axios from "axios";
import * as cheerio from "cheerio";
import fs from "fs";
import { extractProduct } from "./product.js";

const urlsFile = "./urls.json";
const resultsFile = "./direct-store-exclusives.json";
const catalogUrl = "https://www.graphicaudiointernational.net/our-productions/direct-store-exclusives.html?product_list_limit=all";

/** Scrape a single product page */
async function scrapeProduct(url) {
  const { data: html } = await axios.get(url);
  return extractProduct(html, { sourceUrl: url }).product;
}

/** Get or cache product URLs */
async function getProductUrls() {
  if (fs.existsSync(urlsFile)) {
    console.log("📂 Loading cached product URLs...");
    return JSON.parse(fs.readFileSync(urlsFile));
  }

  console.log("🌐 Fetching catalog (this may take a while)...");
  const { data: listHtml } = await axios.get(catalogUrl);
  const $list = cheerio.load(listHtml);

  const productUrls = $list("li.product-item")
    .filter(function () {
      const sku = $list(this).attr("data-sku");
      return sku && !sku.includes("-SET-");
    })
    .map(function () {
      return $list(this).find("a").first().attr("href");
    })
    .get()
    .filter(Boolean);

  fs.writeFileSync(urlsFile, JSON.stringify(productUrls, null, 2));
  console.log(`✅ Cached ${productUrls.length} product URLs to ${urlsFile}`);
  return productUrls;
}

/** Main scraper */
async function scrapeAll() {
  const productUrls = await getProductUrls();

  let results = [];
  let scrapedUrls = new Set();

  if (fs.existsSync(resultsFile)) {
    results = JSON.parse(fs.readFileSync(resultsFile));
    scrapedUrls = new Set(results.map((r) => r.link));
    console.log(`🔄 Resuming: already scraped ${scrapedUrls.size} products`);
  }

  for (const url of productUrls) {
    if (scrapedUrls.has(url) || scrapedUrls.has(url.replace("graphicaudiointernational.net", "graphicaudio.net")) || scrapedUrls.has(url.replace("graphicaudio.net", "graphicaudiointernational.net"))) {
      console.log(`⏩ Skipping: ${url}`);
      continue;
    }
    console.log(`➡️ Scraping: ${url}`);
    try {
      const product = await scrapeProduct(url);

      if (!product.title) {
        console.error(`❌ Missing title for ${url}, skipping...`);
        continue;
      }
      if (!product.cover) {
        console.warn(`❌ Missing cover image for ${url}, skipping...`);
        continue;
      }

      results.push(product);
      fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
      console.log(`💾 Saved: ${url}`);
    } catch (err) {
      console.error(`❌ Failed: ${url} - ${err.message}`);
    }
  }

  console.log(`\n🎉 Done! Total products scraped: ${results.length}`);
}

scrapeAll();
