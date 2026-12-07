export interface HudStartPayload {
  text: string | null;
  provider?: string | null;
  voice?: string | null;
}

export interface HudSynthesizingPayload {
  text: string | null;
  provider?: string | null;
  voice?: string | null;
  duration_ms?: number;
}

export interface HudPlaybackStartPayload {
  text: string | null;
  provider?: string | null;
  voice?: string | null;
}

export interface SynthesisProgressPayload {
  estimated_total_ms: number | null;
  elapsed_ms: number;
  fragment_index: number;
  fragment_total: number;
  is_paginated: boolean;
  confidence: number;
  text_preview: string;
  total_chars: number;
  processed_chars: number;
}

export interface PaginationPayload {
  current_index: number;
  total: number;
  is_paginated: boolean;
}

export interface ClipboardCopiedPayload {
  trigger_window_ms: number;
}

export interface AmplitudePayload {
  bars: number[];
}

/** Position in the audio actually being played, relative to this fragment. */
export interface HudCaptionPayload {
  captions?: import("#lib/models/captions").CaptionAlignment | null;
  text: string;
  position_ms: number;
  duration_ms: number;
  paused: boolean;
  active: boolean;
  /**
   * Zero-based pagination fragment the playhead sits in. The Rust JIT gate uses
   * it to tell which fragment is audible; omitted before playback activates.
   */
  fragment_index?: number;
  /**
   * Progress through the whole reading, 0 to 1. `position_ms` and `duration_ms`
   * cover one fragment only. Omitted until a fragment's length is measured.
   */
  reading_progress?: number;
}
