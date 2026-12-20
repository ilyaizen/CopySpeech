// Single lookup point for active effect by id. New effects register here.

import type { Effect, EffectId } from "./types";
import { walkieTalkie } from "./walkie-talkie";
import { gameBoy } from "./game-boy";
import { cyberpunk } from "./cyberpunk";
import { holocall } from "./holocall";

interface EffectLookup {
  none: Effect | null;
  walkie_talkie: Effect | null;
  game_boy: Effect | null;
  cyberpunk: Effect | null;
  holocall: Effect | null;
}

const EFFECTS: EffectLookup = {
  none: null,
  walkie_talkie: walkieTalkie,
  game_boy: gameBoy,
  cyberpunk,
  holocall
};

export function getEffect(id: EffectId): Effect | null {
  return EFFECTS[id] ?? null;
}
