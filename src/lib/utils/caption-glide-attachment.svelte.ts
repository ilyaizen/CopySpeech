import { untrack } from "svelte";
import type { Attachment } from "svelte/attachments";
import { captionGlide, type CaptionGlideParams } from "#lib/utils/caption-glide";

/**
 * `captionGlide` as an attachment (`{@attach ...}`). The params getter is read
 * inside an effect, so the glide repaints whenever its inputs change, the same
 * as the action's `update` did.
 */
export function captionGlideAttachment(params: () => CaptionGlideParams): Attachment<HTMLElement> {
  return (host) => {
    const handle = captionGlide(host, untrack(params));
    $effect(() => {
      handle.update?.(params());
    });
    return () => handle.destroy?.();
  };
}
