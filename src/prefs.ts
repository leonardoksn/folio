// Small settings kept in localStorage under `folio.`: how the shelf is arranged, the wall, the board. A browser
// that refuses localStorage (private mode, storage off) still runs, with the defaults.

const PREFIX = 'folio.';

export function pref(key: string, fallback: string): string {
  try {
    return localStorage.getItem(PREFIX + key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function setPref(key: string, value: string): void {
  try {
    localStorage.setItem(PREFIX + key, value);
  } catch {
    // (not kept: the setting holds for this visit only)
  }
}
