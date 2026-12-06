/**
 * Inline status message for one component or store.
 *
 * Replaces toasts. Holds one message at a time and clears it after a delay,
 * as a toast did. Render it with StatusLine (components/status-line.svelte).
 */

export type StatusKind = "success" | "error" | "notice";

export const STATUS_DURATION_MS = {
  success: 4000,
  notice: 15000,
  error: 15000
} satisfies Record<StatusKind, number>;

export class InlineStatus {
  current = $state<{ kind: StatusKind; text: string } | null>(null);
  #timer: ReturnType<typeof setTimeout> | undefined;

  show(kind: StatusKind, text: string): void {
    clearTimeout(this.#timer);
    this.current = { kind, text };
    this.#timer = setTimeout(() => {
      this.current = null;
    }, STATUS_DURATION_MS[kind]);
  }

  clear(): void {
    clearTimeout(this.#timer);
    this.current = null;
  }
}
