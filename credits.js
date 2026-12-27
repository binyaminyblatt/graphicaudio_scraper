import { attr, cleanText, descendants, elements, first, hasClass, inside, tagged, text } from "./html.js";

const roles = new Map([
  ["starring", "performer"], ["cast", "performer"], ["also starring", "performer"],
  ["also with", "performer"], ["narrated by", "performer"], ["narrator", "performer"],
  ["directed by", "director"], ["director", "director"], ["directors", "director"],
  ["book adapted for graphicaudio by", "adapter"], ["adapted by", "adapter"], ["adapter", "adapter"],
  ["dialogue editor", "dialogue_editor"], ["dialogue editors", "dialogue_editor"],
  ["sound designer", "sound_designer"], ["sound designers", "sound_designer"],
  ["producer", "producer"], ["producers", "producer"],
  ["executive producer", "executive_producer"], ["executive producers", "executive_producer"],
  ["original theme music", "theme_music"], ["theme music", "theme_music"],
  ["additional original music", "music"], ["original music", "music"], ["music", "music"],
  ["cover illustrator", "cover_illustrator"], ["cover illustration", "cover_illustrator"],
]);

const labelKey = label => label.replace(/:\s*$/, "").toLowerCase();
const metadataLabels = new Set([
  "format", "isbn", "isbn #", "genre", "sku", "release date", "running time",
  "approximate running time", "content rating", "language", "description", "author", "copyright",
]);
const isRow = hasClass("attribute");
const isWrapper = hasClass("additional-attributes-wrapper");
const isCreditLink = node => node.tagName === "a" && hasClass("credit")(node);
const layoutTags = new Set(["address", "article", "blockquote", "div", "li", "p", "section"]);
const heading = node => (node.tagName === "strong" || node.tagName === "b") && /^[^:]{1,80}:$/.test(cleanText(text(node)) ?? "");

// Keep the source text intact apart from display whitespace. Link ranges protect
// names that contain punctuation; a credit link does not distinguish actor from role.
function sourceRow(label, nodes) {
  let raw = "";
  const links = [];
  function append(node) {
    if (node.nodeName === "#text") {
      raw += node.value.replace(/\s+/g, " ");
    } else if (node.tagName === "br") {
      raw += "\n";
    } else if (!["script", "style", "template"].includes(node.tagName)) {
      const start = raw.length;
      for (const child of node.childNodes ?? []) append(child);
      if (isCreditLink(node) || (node.tagName === "a" && attr(node, "href"))) {
        links.push({ start, end: raw.length });
      }
      if (layoutTags.has(node.tagName)) raw += "\n";
    }
  }
  for (const node of nodes) append(node);
  return { label, text: cleanText(raw) ?? "", raw, links };
}

function modernRows(doc) {
  const rows = [];
  for (const node of descendants(doc, isRow)) {
    if (!inside(node, isWrapper)) continue;
    const value = first(node, hasClass("attribute-value"));
    const label = cleanText(text(first(node, hasClass("attribute-label")))) ?? "";
    if (metadataLabels.has(labelKey(label))) continue;
    if (value) rows.push(sourceRow(label, [value]));
    else if (label) rows.push(sourceRow(label, []));
  }
  return rows;
}

function archiveTable(doc) {
  return first(doc, node => attr(node, "id") === "product-attribute-specs-table");
}

function tableRows(table) {
  const rows = [];
  for (const tr of descendants(table, tagged("tr"))) {
    const cells = elements(tr).filter(cell => cell.tagName === "th" || cell.tagName === "td");
    if (!cells.length) continue;
    const [firstCell, ...rest] = cells;
    const firstText = cleanText(text(firstCell)) ?? "";
    const key = labelKey(firstText);
    const explicitLabel = firstCell.tagName === "th" || hasClass("label")(firstCell)
      || (rest.length && (firstText.endsWith(":") || roles.has(key) || metadataLabels.has(key)));
    const label = explicitLabel ? firstText : "";
    if (metadataLabels.has(labelKey(label))) continue;
    const values = explicitLabel ? rest : cells;
    rows.push(sourceRow(label, values.flatMap(cell => [...cell.childNodes, { tagName: "br" }])));
  }
  return rows;
}

function linkedRows(doc) {
  const headings = [...descendants(doc, heading)];
  if (!headings.some(node => roles.has(labelKey(cleanText(text(node)))))) return [];
  const rows = [];
  for (const node of headings) {
    const label = cleanText(text(node));
    if (metadataLabels.has(labelKey(label))) continue;
    const siblings = node.parentNode.childNodes;
    const valueNodes = [];
    for (const sibling of siblings.slice(siblings.indexOf(node) + 1)) {
      if (heading(sibling) || (layoutTags.has(sibling.tagName) && first(sibling, heading))) break;
      valueNodes.push(sibling);
    }
    rows.push(sourceRow(label, valueNodes));
  }
  return rows;
}

// Active punctuation is only outside links and balanced parentheses. Line breaks and
// explicit introductions separate clauses; commas and conjunctions alone do not.
function separators({ raw, links }) {
  const out = [];
  let link = 0;
  let depth = 0;
  for (const match of raw.matchAll(/[();,\n]|\b(?:also\s+with|narrated\s+by|(?:with\s+)?additional\s+performances\s+by|featuring|with|and|as)\b|\s&\s/gi)) {
    while (links[link]?.end <= match.index) link++;
    if (links[link]?.start <= match.index && match.index < links[link].end) continue;
    const token = cleanText(match[0])?.toLowerCase() ?? "\n";
    if (token === "(") depth++;
    else if (token === ")") {
      if (!depth) return null;
      depth--;
    } else if (!depth) {
      let start = match.index;
      // In “A as X, and B as Y” the Oxford comma and conjunction
      // form one boundary. A separate comma suggests a trailing orphan role.
      if (token === "and" && out.at(-1)?.token === "," && !raw.slice(out.at(-1).end, start).trim()) {
        start = out.pop().start;
      }
      if (clauseSeparators.has(token) && token !== ";" && token !== "\n") {
        while (start > 0 && /[ \t]/.test(raw[start - 1])) start--;
        if (/[.,]/.test(raw[start - 1] ?? "") && !links.some(link => link.end === start)) start--;
        if (out.at(-1)?.start === start && out.at(-1).token === ",") out.pop();
      }
      out.push({ token, start, end: match.index + match[0].length });
    }
  }
  return depth ? null : out;
}

const listSeparators = new Set([",", "and", "&"]);
const supportingIntroductions = new Set(["also with", "featuring", "with additional performances by", "additional performances by"]);
const clauseSeparators = new Set(["with", ...supportingIntroductions, ";", "\n", "narrated by"]);
const explicitNarrator = /^(?:the )?narrator$/i;

function span(source, start, end) {
  const value = cleanText(source.raw.slice(start, end));
  if (!value || !/[\p{L}\p{N}]/u.test(value)) return null;
  if (source.links.filter(link => link.start < end && link.end > start && cleanText(source.raw.slice(Math.max(start, link.start), Math.min(end, link.end)))).length > 1) return null;
  // A full stop outside the final link is sentence punctuation, not
  // part of the spelling. Preserve linked initials and suffixes such as Jr.
  if (value.endsWith(".") && source.links.some(link => link.end <= end && link.end > start && source.raw.slice(link.end, end).trim() === ".")) {
    return value.slice(0, -1).trimEnd();
  }
  return value;
}

function splitList(source, start, end, separators) {
  const items = [];
  for (const separator of separators) {
    const item = span(source, start, separator.start);
    if (item) items.push(item);
    else if (cleanText(source.raw.slice(start, separator.start))) return null;
    start = separator.end;
  }
  const tail = span(source, start, end);
  if (tail) items.push(tail);
  else if (cleanText(source.raw.slice(start, end))) return null;
  return items;
}

function performerClause(source, start, end, tokens, narrator, support, add, review) {
  const links = tokens.filter(t => t.token === "as");
  const list = tokens.filter(t => listSeparators.has(t.token));
  if (!links.length) {
    if (!cleanText(source.raw.slice(start, end))) return;
    const names = splitList(source, start, end, list);
    if (!names?.length) review("unparseable_performers");
    else for (const name of names) add(name, undefined, narrator);
    return;
  }

  const pairs = links.map((as, i) => {
    const previous = links[i - 1];
    const boundary = list.findLast(t => t.start > (previous?.end ?? start - 1) && t.end <= as.start);
    return { as, boundary };
  });
  // A second "as" without a named boundary makes the entire association uncertain.
  if (pairs.slice(1).some(pair => !pair.boundary)) {
    review("ambiguous_pairing");
    return;
  }
  for (let i = 0; i < pairs.length; i++) {
    const { as, boundary } = pairs[i];
    if (i === 0 && boundary) {
      const prefix = splitList(source, start, boundary.start, list.filter(t => t.end <= boundary.start));
      if (support && prefix?.length) {
        for (const name of prefix) add(name);
      } else {
        review("ambiguous_performer_prefix");
      }
    }
    const name = span(source, boundary?.end ?? start, as.start);
    const characterEnd = pairs[i + 1]?.boundary.start ?? end;
    const roleTokens = list.filter(t => t.start >= as.end && t.end <= characterEnd);
    // Bare comma-separated material can also be an unlabelled supporting cast.
    // A coordinated role list (e.g. "Rain, Wind and Fog") has an explicit join.
    const ambiguousTail = roleTokens.some(t => t.token === ",") && roleTokens.at(-1).token === ",";
    const characters = ambiguousTail
      ? [span(source, as.end, roleTokens[0].start)].filter(Boolean)
      : splitList(source, as.end, characterEnd, roleTokens);
    if (ambiguousTail) review("ambiguous_character_list");
    if (!name || !characters?.length) {
      review("unparseable_pairing");
      if (name) add(name, undefined, narrator);
    } else {
      add(name, characters, narrator || characters.some(role => explicitNarrator.test(role)));
    }
  }
}

function parseRows(sources) {
  const creditRows = [];
  const credits = [];
  const creditReview = [];
  for (const [row, source] of sources.entries()) {
    const { label, text } = source;
    creditRows.push({ label, text });
    const key = labelKey(label);
    const role = roles.get(key);
    const reasons = new Set();
    const review = reason => reasons.add(reason);
    const add = (name, characters, narrator) => credits.push({
      row, role, name,
      ...(characters && { characters }),
      ...(narrator && { narrator: true }),
    });
    if (!role) review("unknown_label");
    else if (!text) review("empty_row");
    else {
      const tokens = separators(source);
      if (!tokens) review("unbalanced_parentheses");
      else if (role === "performer") {
        let start = 0;
        let from = 0;
        let narrator = key === "narrator" || key === "narrated by";
        let support = key === "also with" || key === "also starring";
        for (const [i, t] of tokens.entries()) {
          if (!clauseSeparators.has(t.token)) continue;
          // A new sentence or a semicolon introduces a supporting list.
          // Bare “with” may instead belong to a character (“Dragon with Wings”).
          const startsList = t.token === "with" && (source.raw[t.start] === "." || !source.raw.slice(start, t.start).trim());
          if (t.token === "with" && !startsList) {
            const close = tokens.findIndex((next, j) => j > i && clauseSeparators.has(next.token));
            const hasPair = tokens.slice(i + 1, close < 0 ? undefined : close).some(next => next.token === "as");
            if (!hasPair) {
              review("ambiguous_with_clause");
              start = close < 0 ? source.raw.length : tokens[close].start;
              from = close < 0 ? tokens.length : close;
              if (close < 0) break;
              narrator = false;
              continue;
            }
          }
          performerClause(source, start, t.start, tokens.slice(from, i), narrator, support, add, review);
          start = t.end;
          from = i + 1;
          narrator = t.token === "narrated by";
          support = startsList || supportingIntroductions.has(t.token);
        }
        performerClause(source, start, source.raw.length, tokens.slice(from), narrator, support, add, review);
      } else {
        // Parentheses and linked group names can contain commas or conjunctions.
        const joins = tokens.filter(t => listSeparators.has(t.token) || t.token === ";" || t.token === "\n");
        const names = splitList(source, 0, source.raw.length, joins);
        if (names?.length) for (const name of names) add(name);
        else review("unparseable_names");
      }
    }
    if (!credits.some(credit => credit.row === row) && !reasons.size) review("unparseable_row");
    for (const reason of reasons) creditReview.push({ row, reason });
  }
  return { creditVersion: 1, creditRows, credits, creditReview };
}

export function extractCredits(doc, { archived, linkedDoc }) {
  const modern = modernRows(doc);
  const modernCast = () => [...new Set(
    [...descendants(doc, isCreditLink)].filter(node => inside(node, isRow) && inside(node, isWrapper)).map(node => cleanText(text(node))).filter(Boolean),
  )];
  if (!archived || modern.length) return { ...parseRows(modern), cast: modernCast() };

  const table = archiveTable(doc);
  const body = elements(table).find(tagged("tbody"));
  const legacyRow = elements(body)[1];
  const legacyCells = elements(legacyRow).filter(tagged("td"));
  const linkedStarring = first(linkedDoc, node => node.tagName === "strong" && text(node).includes("Starring:"));
  const legacyText = legacyCells.length ? legacyCells.map(text) : [
    linkedStarring?.parentNode.childNodes[linkedStarring.parentNode.childNodes.indexOf(linkedStarring) + 1]?.value ?? "",
  ];
  const cast = [...new Set(legacyText.flatMap(value => value.split(/,| and /i)).map(cleanText).filter(Boolean))];
  const mainRows = tableRows(table);
  const linked = linkedDoc ? linkedRows(linkedDoc) : [];
  return { ...parseRows(mainRows.concat(linked)), cast, linkedRowsFound: linked.some(row => row.text) };
}
