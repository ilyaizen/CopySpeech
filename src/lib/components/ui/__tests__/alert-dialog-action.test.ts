// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vite-plus/test";
import { cleanup, render, screen } from "@testing-library/svelte";
import AlertDialogAction from "../alert-dialog/alert-dialog-action.svelte";
import Fixture from "./alert-dialog-action-fixture.svelte";

afterEach(() => {
  cleanup();
});

describe("AlertDialogAction", () => {
  it('applies the destructive variant when variant="destructive" is passed', () => {
    render(Fixture, { Action: AlertDialogAction, variant: "destructive" });
    const button = screen.getByRole("button", { name: "Confirm" });

    expect(button.className).toContain("--destructive-gradient");
    expect(button.className).not.toContain("--primary-gradient");
  });

  it("keeps the default primary gradient when no variant is passed", () => {
    render(Fixture, { Action: AlertDialogAction });
    const button = screen.getByRole("button", { name: "Confirm" });

    expect(button.className).toContain("--primary-gradient");
    expect(button.className).not.toContain("--destructive-gradient");
  });
});
