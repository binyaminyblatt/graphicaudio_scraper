import { parse } from "parse5";

export const parseHtml = parse;
export const attr = (node, name) => node?.attrs?.find(a => a.name === name)?.value;
export const tagged = tag => node => node.tagName === tag;
export const hasClass = name => node => attr(node, "class")?.split(/\s+/).includes(name);
export const elements = node => (node?.childNodes ?? []).filter(child => child.tagName);

export function* descendants(node, test) {
  for (const child of node?.childNodes ?? []) {
    if (test(child)) yield child;
    yield* descendants(child, test);
  }
}

export function first(node, test) {
  return descendants(node, test).next().value;
}

export function inside(node, test) {
  for (let parent = node.parentNode; parent; parent = parent.parentNode) {
    if (test(parent)) return true;
  }
  return false;
}

export function text(node) {
  if (node?.nodeName === "#text") return node.value;
  return node?.childNodes?.map(text).join("") ?? "";
}

export function cleanText(value) {
  return value?.replace(/\s+/g, " ").trim() || null;
}
