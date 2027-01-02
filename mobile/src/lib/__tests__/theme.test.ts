import { describe, expect, it } from "vite-plus/test";
import { applyTheme, resolveTheme, type ThemeTarget } from "../theme";

/** A root element with only the properties applyTheme writes. */
function fakeDocument() {
  // SAFETY: the fake holds the dataset and style that applyTheme writes, and nothing else of the root.
  const root = { dataset: {} as Record<string, string>, style: { colorScheme: "" } };
  // SAFETY: applyTheme reads and writes only documentElement.dataset and documentElement.style, which the fake provides.
  const doc = { documentElement: root } as ThemeTarget;
  return { doc, root };
}

describe("theme", () => {
  it("resolves an explicit light or dark choice regardless of the system", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("dark", true)).toBe("dark");
  });

  it("follows the system scheme when the preference is system", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("sets data-theme and color-scheme on the root element", () => {
    const { doc, root } = fakeDocument();
    expect(applyTheme(doc, "dark", false)).toBe("dark");
    expect(root.dataset.theme).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");

    expect(applyTheme(doc, "light", true)).toBe("light");
    expect(root.dataset.theme).toBe("light");
    expect(root.style.colorScheme).toBe("light");
  });

  it("uses the system scheme for the system preference", () => {
    const { doc, root } = fakeDocument();
    applyTheme(doc, "system", true);
    expect(root.dataset.theme).toBe("dark");
    applyTheme(doc, "system", false);
    expect(root.dataset.theme).toBe("light");
    expect(root.style.colorScheme).toBe("light");
  });

  it("reads the system scheme from matchMedia when none is given", () => {
    const { doc, root } = fakeDocument();
    // SAFETY: the test swaps in a matchMedia stub on globalThis and restores the original in finally.
    const host = globalThis as { matchMedia?: (query: string) => { matches: boolean } };
    const before = host.matchMedia;
    host.matchMedia = (query: string) => ({ matches: query === "(prefers-color-scheme: dark)" });
    try {
      expect(applyTheme(doc, "system")).toBe("dark");
      expect(root.dataset.theme).toBe("dark");
    } finally {
      host.matchMedia = before;
    }
  });
});
