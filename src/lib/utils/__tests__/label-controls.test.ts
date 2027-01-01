// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { labelControls } from "../label-controls";

let host: HTMLElement | null = null;

afterEach(() => {
  host?.remove();
  host = null;
});

function mount(html: string): HTMLElement {
  host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

describe("labelControls", () => {
  it("names unlabelled controls after the row label", () => {
    const row = mount(`
      <select id="lang"><option>en</option></select>
      <button role="switch" aria-checked="false" id="dbl"></button>
      <input type="range" id="vol" />
    `);
    labelControls(row, "row-label-1");

    for (const selector of ["#lang", "#dbl", "#vol"]) {
      expect(row.querySelector(selector)?.getAttribute("aria-labelledby")).toBe("row-label-1");
    }
  });

  it("keeps a control's own accessible name", () => {
    const row = mount(`
      <button role="switch" aria-label="Own name" id="a"></button>
      <button role="switch" aria-labelledby="other" id="b"></button>
    `);
    labelControls(row, "row-label-2");

    expect(row.querySelector("#a")?.hasAttribute("aria-labelledby")).toBe(false);
    expect(row.querySelector("#b")?.getAttribute("aria-labelledby")).toBe("other");
  });

  it("labels controls that render later behind a conditional block", async () => {
    const row = mount(`<div id="slot"></div>`);
    labelControls(row, "row-label-3");

    row.querySelector("#slot")!.innerHTML = `<input type="range" id="late" />`;
    await vi.waitFor(() => {
      expect(row.querySelector("#late")?.getAttribute("aria-labelledby")).toBe("row-label-3");
    });
  });

  it("stops observing after cleanup", async () => {
    const row = mount(`<div id="slot"></div>`);
    const cleanup = labelControls(row, "row-label-4");
    cleanup();

    row.querySelector("#slot")!.innerHTML = `<select id="gone"></select>`;
    await Promise.resolve();

    expect(row.querySelector("#gone")?.hasAttribute("aria-labelledby")).toBe(false);
  });
});
