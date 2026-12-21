import axios from "axios";

const AUDIBLE_HEADERS = {
  "User-Agent": "Mozilla/5.0",
};

/**
 * Convert a 13-digit 978-prefixed ISBN to its ISBN-10 equivalent.
 * Returns null for non-978 ISBNs (e.g., 979-prefixed ISBNs).
 */
export function isbn13to10(isbn13) {
  if (!isbn13 || !/^978\d{10}$/.test(isbn13)) return null;
  const body = isbn13.slice(3, 12);
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += parseInt(body[i], 10) * (10 - i);
  }
  const rem = 11 - (sum % 11);
  const check = rem === 10 ? "X" : rem === 11 ? "0" : String(rem);
  return body + check;
}

/**
 * Look up the Audible ASIN for a given ISBN-13 using Audible's catalog API.
 * 1. Searches Audible catalog by ISBN-13 keyword (finds B0... ASINs and indexed ISBN-10s).
 * 2. Falls back to direct ISBN-10 product lookup for 978-prefixed ISBNs.
 * Returns the ASIN string if found and verified to match the ISBN, otherwise null.
 */
export async function lookupAsinByIsbn(isbn) {
  if (!isbn) return null;

  try {
    const searchUrl = `https://api.audible.com/1.0/catalog/products?keywords=${encodeURIComponent(isbn)}&response_groups=product_details`;
    const { data } = await axios.get(searchUrl, {
      headers: AUDIBLE_HEADERS,
      timeout: 10000,
    });
    const match = (data?.products || []).find((p) => p.isbn === isbn && p.asin);
    if (match) return match.asin;
  } catch (err) {
    // Fall through to ISBN-10 check on transient search errors
  }

  const isbn10 = isbn13to10(isbn);
  if (isbn10) {
    try {
      const productUrl = `https://api.audible.com/1.0/catalog/products/${isbn10}?response_groups=product_details`;
      const { status, data } = await axios.get(productUrl, {
        headers: AUDIBLE_HEADERS,
        timeout: 10000,
        validateStatus: (s) => s === 200 || s === 404,
      });
      if (status === 200 && data?.product?.isbn === isbn && data?.product?.asin) {
        return data.product.asin;
      }
    } catch (err) {
      // Ignore network/timeout errors and return null
    }
  }

  return null;
}
