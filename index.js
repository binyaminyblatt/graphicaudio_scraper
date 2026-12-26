import axios from "axios";
import { extractProduct } from "./product.js";
import fs from "fs";
import {getFilteredUrls} from "./SitemapUrls.js";
import {lookupAsinByIsbn} from "./audibleAsin.js";


const urlsFile = "./urls.json";
const resultsFile = "./results.json";

/** Scrape a single product page */
async function scrapeProduct(url) {
  const { data: html } = await axios.get(url);
  const { product } = extractProduct(html, { sourceUrl: url });
  if (product.title && product.cover && product.isbn) {
    const asin = await lookupAsinByIsbn(product.isbn);
    if (asin) {
      product.asin = asin;
      product.asinSource = { type: "isbn_lookup", isbn: product.isbn, provider: "audible" };
    }
  }
  return product;
}

/** Get or cache product URLs */
async function getProductUrls() {
  if (fs.existsSync(urlsFile)) {
    console.log("📂 Loading cached product URLs...");
    return JSON.parse(fs.readFileSync(urlsFile));
  }
  console.log("🌐 Fetching catalog (this may take a while)...");

  const sitemapUrls = await getFilteredUrls();

  console.log(`🌐 Using sitemap URLs: ${sitemapUrls.length}`);

  fs.writeFileSync(urlsFile, JSON.stringify(sitemapUrls, null, 2));

  console.log(`✅ Cached ${sitemapUrls.length} product URLs`);
  return sitemapUrls;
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
