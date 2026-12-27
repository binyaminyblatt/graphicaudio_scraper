import { extractCredits } from "./credits.js";
import { attr, cleanText, descendants, elements, first, hasClass, inside, parseHtml, tagged, text } from "./html.js";

const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const byId = id => node => attr(node, "id") === id;
const nth = (node, oneBased) => elements(node)[oneBased - 1];
const classNode = (node, name) => first(node, hasClass(name));
const classText = (node, name) => cleanText(text(classNode(node, name)));

export function normalizeIsbn(value) {
  if (typeof value !== "string") return null;
  const id = value.trim().replace(/^(?:ISBN(?:[- ](?:10|13))?\s*[#:]*\s*)/i, "").replace(/[\s-]/g, "").toUpperCase();
  if (/^\d{9}[\dX]$/.test(id)) {
    let total = 0;
    for (let i = 0; i < 10; i++) total += (id[i] === "X" ? 10 : Number(id[i])) * (10 - i);
    if (total % 11 === 0) return id;
  } else if (/^97[89]\d{10}$/.test(id)) {
    let total = 0;
    for (let i = 0; i < 13; i++) total += Number(id[i]) * (i % 2 ? 3 : 1);
    if (total % 10 === 0) return id;
  }
  return null;
}

function calendarDate(value) {
  if (!value) return null;
  const input = value.replace(/^Release Date:\s*/i, "");
  let match, year, month, day;
  if ((match = input.match(/^(\d{4})-(\d{2})-(\d{2})$/))) {
    [, year, month, day] = match;
  } else if ((match = input.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) {
    [, month, day, year] = match;
  } else if ((match = input.match(/^([A-Za-z]+)\.? (\d{1,2}),? (\d{4})$/))) {
    [, month, day, year] = match;
    const index = months.indexOf(month.slice(0, 3).toLowerCase());
    if (index < 0) return null;
    month = String(index + 1);
  } else return null;
  const local = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const date = new Date(`${local}T00:00:00.000Z`);
  return !isNaN(date) && date.toISOString().startsWith(local) ? local : null;
}

function titleFields(rawtitle, seriesName, issues) {
  let title = rawtitle;
  let seriesPosition;
  let partNumber;
  let partCount;
  if (title) {
    const knownPrefix = seriesName && title.slice(0, seriesName.length + 1).toLowerCase() === `${seriesName.toLowerCase()} `;
    const positionText = knownPrefix ? title.slice(seriesName.length + 1) : title;
    const position = positionText.match(/^([^:]*?\s+)?(\d+(?:\.\d+)?)\s*:\s*(.+)$/);
    if (position) {
      const [, leading = "", ordinal, remainder] = position;
      const prefix = leading.trimEnd();
      const explicit = knownPrefix || /(?:^|\s)(?:episode(?: number)?|volume|book)$/i.test(prefix);
      // Older pages put a short ordinal after an alternate series name. A
      // four-digit token without a known prefix may instead be part of a title.
      const plausiblePrefix = !prefix || (prefix.length <= 100 && /\p{L}/u.test(prefix));
      if (explicit || (plausiblePrefix && /^\d{1,3}(?:\.|$)/.test(ordinal))) {
        seriesPosition = ordinal;
        title = remainder;
      }
    }
    const part = title.match(/\s*\((?:part\s+)?(\d+)\s+of\s+(\d+)\)(?=\s*(?:$|[-–—:]\s+\S))/i);
    if (part) {
      const number = Number(part[1]);
      const count = Number(part[2]);
      if (Number.isSafeInteger(number) && Number.isSafeInteger(count) && number > 0 && number <= count && part.index > 0) {
        partNumber = number;
        partCount = count;
        title = `${title.slice(0, part.index)}${title.slice(part.index + part[0].length)}`.trim();
      } else issues.push({ field: "partNumber", reason: "invalid_part_marker" });
    }
  }
  // A decimal position can be represented in the legacy episode number only
  // if it has no fractional value. It cannot share an episode code with a part.
  const episodePart = title ? String(partNumber ?? 1) : null;
  const positionNumber = Number(seriesPosition);
  const episodeNumber = Number.isSafeInteger(positionNumber) && /^\d+(?:\.0+)?$/.test(seriesPosition)
    ? positionNumber : null;
  const episodeCode = seriesPosition?.includes(".") ? (partNumber === undefined ? seriesPosition : null)
    : episodeNumber ? `${episodeNumber}.${episodePart}` : null;
  return {
    title, rawtitle, episodeNumber, episodePart, episodeCode,
    totalParts: title ? String(partCount ?? 1) : null,
    ...(seriesPosition !== undefined && { seriesPosition }),
    ...(partNumber !== undefined && { partNumber, partCount }),
  };
}

function httpUrl(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value.trim(), base);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function replayParts(url) {
  return url?.hostname === "web.archive.org"
    ? url.href.match(/^(https?:\/\/web\.archive\.org\/web\/\d{1,14})[a-z_]*\/(https?:\/\/.+)$/i) : null;
}

export function originalUrl(sourceUrl) {
  const source = httpUrl(sourceUrl);
  return replayParts(source)?.[2] ?? source?.href ?? null;
}

function captureUrl(value, sourceUrl, modifier = "") {
  if (!value?.trim()) return null;
  const archive = replayParts(httpUrl(sourceUrl));
  const explicit = httpUrl(value, sourceUrl);
  if (!archive || explicit?.hostname === "web.archive.org" && explicit.pathname.startsWith("/web/")) return explicit?.href ?? null;
  const original = httpUrl(value, archive[2]);
  return original ? `${archive[1]}${modifier}/${original.href}` : null;
}

function coverUrl(value, sourceUrl, fromPage = false) {
  const url = httpUrl(value, sourceUrl);
  const path = replayParts(url)?.[2] ?? url?.pathname;
  if (!path || /\/(?:tempcover\.jpg|undefined|null)(?:[?#].*)?$/i.test(path)) return null;
  return fromPage ? captureUrl(value, sourceUrl, "im_") : url.href;
}

const productItem = node => node.tagName === "li" && hasClass("item")(node);

export function archiveCatalogItems(html, catalogUrl) {
  const doc = parseHtml(html);
  const items = [];
  for (const item of descendants(doc, productItem)) {
    if (!inside(item, node => node.tagName === "ul" && hasClass("products-grid")(node))
      || !inside(item, node => node.tagName === "div" && hasClass("wrapper")(node))) continue;
    const a = first(item, tagged("a"));
    const href = attr(a, "href");
    if (!href || href.includes("usb")) continue;
    const url = captureUrl(href, catalogUrl);
    if (!url) continue;
    const image = first(item, node => node.tagName === "img" && inside(node, tagged("a")));
    const cover = coverUrl(attr(image, "src"), catalogUrl, true);
    items.push({ url, cover });
  }
  return items;
}

const fieldText = (doc, className, label) => classText(doc, className)?.replace(label, "").trim() || null;

function olderProductDetails(doc) {
  const content = first(doc, byId("content"));
  const body = elements(elements(content).find(tagged("table"))).find(tagged("tbody"));
  const cell = nth(nth(body, 1), 2);
  const nested = elements(elements(cell).find(tagged("table"))).find(tagged("tbody"));
  return nth(nth(nth(nested, 2), 1), 3);
}

function isbnValues(doc, oldDetails) {
  const node = classNode(doc, "product-isbn");
  if (!node) {
    const detail = cleanText(text(nth(oldDetails, 6))) ?? "";
    return detail.match(/ISBN(?:\s*#)?\s*:\s*([\dX\s-]+)/i)?.slice(1) ?? [];
  }
  // The storefront repeats ISBN digits in an accessibility copy.
  const labelled = [...descendants(node, part => attr(part, "aria-hidden") === "true")];
  return labelled.length ? labelled.map(part => cleanText(text(part))).filter(Boolean)
    : text(node).split(/(?=\bISBN\b)/i).filter(s => s.trim());
}

function pageUrls(doc, sourceUrl) {
  const values = new Set();
  for (const node of descendants(doc, node => 
    (node.tagName === "link" && attr(node, "rel") === "canonical")
    || (node.tagName === "meta" && attr(node, "property") === "og:url"))) {
    const url = httpUrl(attr(node, "href") ?? attr(node, "content"), originalUrl(sourceUrl));
    if (url) values.add(originalUrl(url.href));
  }
  return [...values];
}

export async function loadArchivedProduct(sourceUrl, get, coverFallback) {
  const { data: html } = await get(sourceUrl);
  const options = { sourceUrl, archived: true, coverFallback };
  const extracted = extractProduct(html, options);
  if (!extracted.needsLinkedCredits) return extracted.product;
  const { data: creditsHtml } = await get(extracted.creditsUrl);
  return extractProduct(html, { ...options, creditsHtml }).product;
}

export function extractProduct(html, { sourceUrl, archived = false, creditsHtml, coverFallback } = {}) {
  const link = originalUrl(sourceUrl);
  if (!link || archived !== Boolean(replayParts(httpUrl(sourceUrl)))) {
    throw new Error(archived ? "Expected a Wayback replay URL" : "Expected a product URL, not a Wayback replay URL");
  }
  const doc = parseHtml(html);
  const issues = [];
  const grade = (field, reason) => issues.push({ field, reason });
  const old = archived ? olderProductDetails(doc) : undefined;
  const readerCredits = archived ? first(doc, node => node.tagName === "a" && attr(node, "title") === "Cast and Production Credits") : null;
  const specs = archived ? first(doc, byId("product-attribute-specs-table")) : null;
  const legacyCreditCells = elements(nth(elements(specs).find(tagged("tbody")), 2)).some(tagged("td"));
  const creditsUrl = captureUrl(attr(readerCredits, "href"), sourceUrl);
  const linkedDoc = creditsUrl && creditsHtml ? parseHtml(creditsHtml) : undefined;
  const creditData = extractCredits(doc, { archived, linkedDoc });
  const needsLinkedCredits = Boolean(creditsUrl && !legacyCreditCells);
  const missingCreditsCapture = needsLinkedCredits && !linkedDoc;
  const unrecognizedCreditsCapture = needsLinkedCredits && Boolean(linkedDoc) && !creditData.linkedRowsFound;
  if (missingCreditsCapture) grade("credits", "linked_capture_missing");
  if (unrecognizedCreditsCapture) grade("credits", "linked_capture_unrecognized");
  const creditStatus = !creditData.creditRows.some(row => row.text) ? "unavailable"
    : missingCreditsCapture || unrecognizedCreditsCapture || creditData.creditReview.length ? "partial" : "observed";
  const { linkedRowsFound, ...creditFields } = creditData;

  const rawIsbns = isbnValues(doc, old);
  const validIsbns = new Set(rawIsbns.map(normalizeIsbn).filter(Boolean));
  const isbn = validIsbns.size === 1 ? validIsbns.values().next().value : null;
  if (validIsbns.size > 1) grade("isbn", "conflicting_identifiers");
  else if (rawIsbns.length && !isbn) grade("isbn", "invalid_identifier");

  const rawRelease = classText(doc, "product-releasedate") ?? cleanText(text(nth(old, 6)))?.match(/Release Date:\s*(.+?)\s*(?=ISBN\b|$)/i)?.[1];
  const releaseDateLocal = calendarDate(rawRelease);
  if (rawRelease && !releaseDateLocal) grade("releaseDateLocal", "invalid_calendar_date");
  const rawTitle = classText(doc, "episode-name") ?? (archived ? classText(doc, "ProductNameText") : null);
  const seriesName = classText(doc, "series-name");
  const title = titleFields(rawTitle, seriesName, issues);
  const imgClasses = archived ? ["product-image", "gallery-placeholder__image"] : ["gallery-placeholder__image"];
  let cover = null;
  for (const name of imgClasses) {
    const image = first(doc, node => node.tagName === "img" && hasClass(name)(node));
    cover = coverUrl(attr(image, "src"), sourceUrl, true);
    if (cover) break;
  }
  if (!cover && archived) {
    const image = first(doc, node => node.tagName === "img" && attr(node, "alt") === "Click here to view larger image");
    cover = coverUrl(attr(image, "src"), sourceUrl, true) ?? coverUrl(coverFallback, sourceUrl);
  }
  const author = archived
    ? classText(doc, "product-author")?.replace(/^by\s+/i, "")
      ?? cleanText(text([...descendants(first(doc, byId("breadcrumb")), tagged("a"))][1]))
    : cleanText(text(first(doc, node => node.tagName === "div" && attr(node, "itemprop") === "author")));
  const skuNode = classNode(doc, "product-sku");
  const sku = cleanText(attr(skuNode, "data-product-sku")) ?? cleanText(text(skuNode))?.replace(/^SKU\s*:\s*/i, "");
  const runningTimeText = fieldText(doc, "product-runningtime", /^(?:Approximate )?Running Time:\s*/i);
  const contentRating = fieldText(doc, "product-contentrating", /^Content Rating:\s*/i);
  const product = {
    link,
    ...(archived && { wayback_link: sourceUrl }),
    cover, seriesName, ...title,
    subtitle: classText(doc, "dramatized-adaptation") ?? (archived ? "[Dramatized Adaptation]" : null),
    author,
    releaseDate: releaseDateLocal ? `${releaseDateLocal}T00:00:00.000Z` : null,
    ...(releaseDateLocal && { releaseDateLocal }),
    isbn,
    ...(isbn && { isbnSource: { type: "product_page", url: sourceUrl } }),
    genre: fieldText(doc, "product-genre", /^Genre:\s*/i),
    description: classText(doc, "product-description") ?? (archived ? classText(doc, "description") ?? cleanText(text(nth(old, 1))) : null),
    copyright: classText(doc, "product-copyright") ?? cleanText(text(nth(old, 3))),
    ...(sku && { sku }),
    ...(runningTimeText && { runningTimeText }),
    ...(contentRating && { contentRating }),
    ...creditFields, creditStatus,
    ...(linkedRowsFound && { creditsSourceUrl: creditsUrl }),
  };
  const missing = ["title", "cover", "seriesName", "author", "releaseDateLocal", "isbn", "genre", "description", "copyright", "sku", "runningTimeText", "contentRating"]
    .filter(field => !product[field]);
  const report = {
    missing, issues, creditStatus, creditRows: product.creditRows.length, credits: product.credits.length,
    creditReview: product.creditReview, reviewRows: new Set(product.creditReview.map(item => item.row)).size,
  };
  return {
    product, report, pageUrls: pageUrls(doc, sourceUrl), creditsUrl,
    linkedPageUrls: linkedDoc ? pageUrls(linkedDoc, creditsUrl) : [],
    needsLinkedCredits,
  };
}
