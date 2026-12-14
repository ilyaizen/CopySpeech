import { describe, expect, test } from "bun:test";
import {
  chunkEnd,
  layoutPdf,
  pageFromHash,
  type PdfPage,
  type PdfTextItem
} from "../src/pdf-layout";

const HEIGHT = 792;

function item(
  str: string,
  x: number,
  y: number,
  width = str.length * 5,
  size = 10,
  hasEOL = false
): PdfTextItem {
  return { str, x, y, width, size, hasEOL };
}

/** One whole text line, as a single item that ends the line. */
function line(str: string, x: number, y: number, size = 10): PdfTextItem {
  return item(str, x, y, str.length * 5, size, true);
}

function page(...items: PdfTextItem[]): PdfPage {
  return { width: 612, height: HEIGHT, items };
}

describe("layoutPdf", () => {
  test("joins items on one line with a space only across a gap", () => {
    expect(layoutPdf([page(item("Hello", 72, 600, 30), item("world", 105, 600, 30))])).toEqual([
      { kind: "paragraph", text: "Hello world" }
    ]);
    expect(layoutPdf([page(item("foo", 72, 600, 20), item("bar", 92, 600, 15))])).toEqual([
      { kind: "paragraph", text: "foobar" }
    ]);
  });

  test("ends a line at hasEOL, including on an empty item", () => {
    expect(
      layoutPdf([page(item("alpha", 72, 600, 30, 10, true), item("beta", 102, 600, 20))])
    ).toEqual([{ kind: "paragraph", text: "alpha beta" }]);
    expect(
      layoutPdf([
        page(
          item("alpha", 72, 600, 30),
          item("", 102, 600, 0, 10, true),
          item("beta", 102, 600, 20)
        )
      ])
    ).toEqual([{ kind: "paragraph", text: "alpha beta" }]);
    // Control: without hasEOL the items stay on one line.
    expect(layoutPdf([page(item("alpha", 72, 600, 30), item("beta", 102, 600, 20))])).toEqual([
      { kind: "paragraph", text: "alphabeta" }
    ]);
  });

  test("folds ligatures, drops soft hyphens and collapses whitespace", () => {
    expect(layoutPdf([page(line("ﬁne com\u00ADplete   a\n b", 72, 600))])).toEqual([
      { kind: "paragraph", text: "fine complete a b" }
    ]);
  });

  test("drops running headers and footers repeated on 3 pages", () => {
    const pages = [1, 2, 3].map((n) =>
      page(
        line("Annual Report", 72, 770),
        line(`Body text on page ${n}.`, 72, 600),
        line("Confidential", 72, 20),
        line(`Page ${n} of 3`, 72, 40)
      )
    );
    expect(layoutPdf(pages)).toEqual([
      { kind: "paragraph", text: "Body text on page 1." },
      { kind: "paragraph", text: "Body text on page 2." },
      { kind: "paragraph", text: "Body text on page 3." }
    ]);
  });

  test("drops bare page numbers in header and footer bands on one page", () => {
    expect(
      layoutPdf([page(line("12", 72, 770), line("Body only.", 72, 600), line("- 7 -", 72, 30))])
    ).toEqual([{ kind: "paragraph", text: "Body only." }]);
  });

  test("detects two heading levels and merges a multi-line heading", () => {
    expect(
      layoutPdf([
        page(
          line("Big Title", 72, 700, 20),
          line("Continued", 72, 674, 20),
          line("Sub heading", 72, 640, 14),
          line("Body line one", 72, 610),
          line("Body line two.", 72, 596)
        )
      ])
    ).toEqual([
      { kind: "heading", level: 1, text: "Big Title Continued" },
      { kind: "heading", level: 2, text: "Sub heading" },
      { kind: "paragraph", text: "Body line one Body line two." }
    ]);
  });

  test("starts list items at bullets and numbers, and keeps continuation lines", () => {
    expect(
      layoutPdf([
        page(
          line("• First point that runs", 72, 600),
          line("long continuation.", 84, 586),
          line("2. Second point", 72, 572),
          line("- dash item", 72, 558)
        )
      ])
    ).toEqual([
      { kind: "item", text: "First point that runs long continuation." },
      { kind: "item", text: "2. Second point" },
      { kind: "item", text: "dash item" }
    ]);
  });

  test("breaks a paragraph at a large vertical gap", () => {
    expect(
      layoutPdf([
        page(
          line("alpha one two", 72, 600),
          line("alpha three four", 72, 586),
          line("alpha five six", 72, 572),
          line("beta one two", 72, 516),
          line("beta three four", 72, 502)
        )
      ])
    ).toEqual([
      { kind: "paragraph", text: "alpha one two alpha three four alpha five six" },
      { kind: "paragraph", text: "beta one two beta three four" }
    ]);
  });

  test("continues an unfinished sentence across a page break", () => {
    expect(
      layoutPdf([
        page(line("The sentence keeps going", 72, 100)),
        page(line("and then ends.", 72, 700))
      ])
    ).toEqual([{ kind: "paragraph", text: "The sentence keeps going and then ends." }]);
  });

  test("breaks a paragraph across a page break after a period", () => {
    expect(
      layoutPdf([page(line("It ends here.", 72, 100)), page(line("A new start.", 72, 700))])
    ).toEqual([
      { kind: "paragraph", text: "It ends here." },
      { kind: "paragraph", text: "A new start." }
    ]);
  });

  test("breaks a paragraph at a first-line indent after a period", () => {
    expect(
      layoutPdf([
        page(line("Previous paragraph ends.", 72, 600), line("Indented new paragraph", 100, 586))
      ])
    ).toEqual([
      { kind: "paragraph", text: "Previous paragraph ends." },
      { kind: "paragraph", text: "Indented new paragraph" }
    ]);
  });

  test("joins a word split by a hyphen at a line end", () => {
    expect(layoutPdf([page(line("The exam-", 72, 600), line("ple of the rule", 72, 586))])).toEqual(
      [{ kind: "paragraph", text: "The example of the rule" }]
    );
  });

  test("returns no blocks for no text", () => {
    expect(layoutPdf([])).toEqual([]);
    expect(layoutPdf([page()])).toEqual([]);
  });
});

describe("pageFromHash", () => {
  test("reads the page key with or without other fragment keys", () => {
    expect(pageFromHash("#page=5")).toBe(5);
    expect(pageFromHash("#page=5&zoom=200")).toBe(5);
    expect(pageFromHash("#zoom=1&page=5")).toBe(5);
    expect(pageFromHash("#page=120")).toBe(120);
  });

  test("returns null when the page key is missing", () => {
    expect(pageFromHash("")).toBeNull();
    expect(pageFromHash("#")).toBeNull();
    expect(pageFromHash("#zoom=200")).toBeNull();
  });

  test("returns null for zero, negatives and non-digit values", () => {
    expect(pageFromHash("#page=0")).toBeNull();
    expect(pageFromHash("#page=-1")).toBeNull();
    expect(pageFromHash("#page=5a")).toBeNull();
    expect(pageFromHash("#page=")).toBeNull();
    expect(pageFromHash("#page=1.5")).toBeNull();
    expect(pageFromHash("#page=01")).toBeNull();
  });

  test("returns null for a page beyond the safe integer range", () => {
    expect(pageFromHash("#page=9007199254740993")).toBeNull();
  });
});

describe("chunkEnd", () => {
  // Block lengths: 4, 3, 5, 2. Chunk length of [from, end) adds one per separator.
  const lengths = [4, 3, 5, 2];

  test("ends a chunk after the last block that fits", () => {
    expect(chunkEnd(lengths, 0, 7)).toBe(1); // [0,2) would be 4 + 1 + 3 = 8
    expect(chunkEnd(lengths, 1, 9)).toBe(3); // [1,3) is 3 + 1 + 5 = 9
  });

  test("includes a chunk whose separators bring it exactly to the cap", () => {
    expect(chunkEnd(lengths, 0, 8)).toBe(2); // 4 + 1 + 3 = 8
    expect(chunkEnd([3, 3], 0, 7)).toBe(2); // 3 + 1 + 3 = 7
    expect(chunkEnd([3, 3], 0, 6)).toBe(1); // one more character over the cap
  });

  test("stops at the last block when everything fits", () => {
    expect(chunkEnd(lengths, 0, 100)).toBe(4);
    expect(chunkEnd(lengths, 2, 100)).toBe(4);
  });

  test("returns from when block from alone is over the cap", () => {
    expect(chunkEnd(lengths, 2, 4)).toBe(2); // block 5 > cap 4
    expect(chunkEnd([10, 1], 0, 5)).toBe(0);
  });

  test("handles the last block", () => {
    expect(chunkEnd(lengths, 3, 2)).toBe(4); // exactly the cap
    expect(chunkEnd(lengths, 3, 1)).toBe(3); // block 2 > cap 1
    expect(chunkEnd([5], 0, 5)).toBe(1);
  });

  test("returns from when from is past the last block", () => {
    expect(chunkEnd(lengths, 4, 10)).toBe(4);
    expect(chunkEnd(lengths, 9, 10)).toBe(9);
    expect(chunkEnd([], 0, 10)).toBe(0);
  });
});
