import { Readability } from "@mozilla/readability";
import { captureSelection, type SelectionAnchor } from "./anchor";

/** Parse a clone and map retained text back to the untouched page. */
export function captureArticle(doc: Document): SelectionAnchor | null {
  if (!doc.body || doc.designMode === "on") return null;
  // SAFETY: cloning a Document returns another Document.
  const clone = doc.cloneNode(true) as Document;
  const originalWalker = doc.createTreeWalker(doc.body, 4);
  const cloneWalker = clone.createTreeWalker(clone.body, 4);
  const originals: Text[] = [];
  const copies: Text[] = [];
  let original = originalWalker.nextNode();
  let copy = cloneWalker.nextNode();
  while (original && copy) {
    // SAFETY: both tree walkers use SHOW_TEXT and return only Text nodes.
    originals.push(original as Text);
    // SAFETY: the clone walker also uses SHOW_TEXT.
    copies.push(copy as Text);
    original = originalWalker.nextNode();
    copy = cloneWalker.nextNode();
  }
  if (original || copy) return null;

  // Mark text only in the clone. Readability can serialize its clone and retry;
  // element attributes survive that retry, unlike a map keyed by clone nodes.
  const marker = "data-copyspeech-reader-node";
  const skipElements = "script,style,noscript,textarea,select,svg,math";
  clone.querySelectorAll(`[${marker}]`).forEach((element) => element.removeAttribute(marker));
  copies.forEach((node, index) => {
    if (node.parentElement?.closest(skipElements)) return;
    const span = clone.createElement("span");
    span.setAttribute(marker, String(index));
    node.replaceWith(span);
    span.append(node);
  });

  try {
    const article = new Readability(clone, { serializer: (node) => node }).parse();
    if (!article?.content || !article.textContent || article.textContent.trim().length < 100)
      return null;
    const included = new Set<Text>();
    const walker = clone.createTreeWalker(article.content, 4);
    let node = walker.nextNode();
    while (node) {
      if (node.parentElement?.closest(skipElements)) {
        node = walker.nextNode();
        continue;
      }
      const span = node.parentElement?.closest(`[${marker}]`);
      const id = span?.getAttribute(marker);
      const source = id === null || id === undefined ? undefined : originals[Number(id)];
      if (node.textContent?.trim()) {
        if (!source || source.data !== node.textContent) return null;
        const parent = source.parentElement;
        const title = parent?.closest("h1");
        const byline = parent?.closest(
          '[class*="byline" i],[id*="byline" i],[itemprop="author"],[rel="author"]'
        );
        if (!title && !byline) included.add(source);
      } else if (source && source.data === node.textContent) {
        included.add(source);
      }
      node = walker.nextNode();
    }
    const ordered = originals.filter((item) => included.has(item) && item.data.trim());
    const first = ordered[0];
    const last = ordered.at(-1);
    if (!first || !last) return null;
    const range = doc.createRange();
    range.setStart(first, 0);
    range.setEnd(last, last.length);
    return captureSelection(doc, range, included);
  } catch {
    return null;
  }
}
