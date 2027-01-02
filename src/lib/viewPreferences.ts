const KEY = "gmm-view-preferences";

export type ViewPreferences = {
  showKeyboardHints: boolean;
};

const DEFAULTS: ViewPreferences = {
  showKeyboardHints: true,
};

export function readViewPreferences(): ViewPreferences {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<ViewPreferences>;
    return {
      showKeyboardHints:
        typeof parsed.showKeyboardHints === "boolean"
          ? parsed.showKeyboardHints
          : DEFAULTS.showKeyboardHints,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writeViewPreferences(next: ViewPreferences): void {
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new Event("gmm-view-preferences"));
}
