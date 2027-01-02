/**
 * Experimental Section Reveal Store
 *
 * The Experimental Features (Alpha) row and its settings stay hidden in Settings
 * until the Sanitization row's info button is clicked seven times in a row (the
 * same idea as tapping the Android build number to unlock developer options).
 * Seven more clicks hide the section again. The unlock persists across reloads
 * in localStorage; the partial click count lives in memory only.
 */

const STORAGE_KEY = "copyspeech-experimental-unlocked";
const CLICKS_TO_TOGGLE = 7;

function storedUnlocked(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

class ExperimentalRevealStore {
  private _revealed = $state(false);
  private _clicks = 0;

  constructor() {
    this._revealed = storedUnlocked();
  }

  get revealed(): boolean {
    return this._revealed;
  }

  /** Counts one click; the seventh toggles the section and restarts the count. */
  click(): void {
    this._clicks += 1;
    if (this._clicks < CLICKS_TO_TOGGLE) return;
    this._clicks = 0;
    this._revealed = !this._revealed;
    try {
      if (this._revealed) localStorage.setItem(STORAGE_KEY, "true");
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage can be unavailable (private mode): the unlock then lasts until reload.
    }
  }

  reset(): void {
    this._clicks = 0;
    this._revealed = false;
  }
}

export const experimentalReveal = new ExperimentalRevealStore();
