import { useEffect, useState } from 'react';

/** Light, dark, or whatever the computer is set to. Kept on this computer only. */
export type ThemeChoice = 'light' | 'dark' | 'system';

const KEY = 'perfect-suit.theme';

export function storedTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

/** Sets the theme on the page before anything draws; 'system' leaves it to the stylesheet's colour-scheme query. */
export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
}

export function useTheme(): [ThemeChoice, (next: ThemeChoice) => void] {
  const [choice, setChoice] = useState<ThemeChoice>(storedTheme);
  useEffect(() => {
    applyTheme(choice);
    try {
      if (choice === 'system') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, choice);
    } catch {
      /* private mode: the choice lasts for this visit */
    }
  }, [choice]);
  return [choice, setChoice];
}
