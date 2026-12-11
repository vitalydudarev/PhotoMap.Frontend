import {DOCUMENT} from '@angular/common';
import {Injectable, effect, inject, signal} from '@angular/core';

export type ThemePreference = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'theme-preference';
const PREFERENCES: readonly ThemePreference[] = ['system', 'light', 'dark'];
const THEME_COLOURS = {light: '#f6f7f9', dark: '#0e1013'} as const;

function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (PREFERENCES as readonly string[]).includes(value);
}

/**
 * Writes the chosen theme to `data-theme` on `<html>`; `src/styles/_tokens.scss` reads it.
 * 'system' removes the attribute so the `prefers-color-scheme` media query takes over. The
 * `theme-color` meta follows the theme actually shown, manual or from the OS, rather than the OS alone.
 */
@Injectable({providedIn: 'root'})
export class ThemeService {
  readonly preference = signal<ThemePreference>('system');

  private readonly document = inject(DOCUMENT);
  private readonly darkMedia =
    this.document.defaultView && typeof this.document.defaultView.matchMedia === 'function'
      ? this.document.defaultView.matchMedia('(prefers-color-scheme: dark)')
      : undefined;

  constructor() {
    const stored = this.read();

    if (stored) {
      this.preference.set(stored);
    }

    this.darkMedia?.addEventListener('change', this.updateThemeColour);

    effect(() => {
      const preference = this.preference();
      const root = this.document.documentElement;

      if (preference === 'system') {
        root.removeAttribute('data-theme');
      } else {
        root.setAttribute('data-theme', preference);
      }

      this.write(preference);
      this.updateThemeColour();
    });
  }

  private readonly updateThemeColour = (): void => {
    const preference = this.preference();
    const dark = preference === 'dark' || (preference === 'system' && (this.darkMedia?.matches ?? false));
    const meta = this.document.querySelector('meta[name="theme-color"]');

    meta?.setAttribute('content', dark ? THEME_COLOURS.dark : THEME_COLOURS.light);
  };

  private read(): ThemePreference | undefined {
    try {
      const stored = this.document.defaultView?.localStorage.getItem(STORAGE_KEY);

      return isThemePreference(stored) ? stored : undefined;
    } catch {
      // Storage can be unavailable (private mode, blocked cookies); the default is fine.
      return undefined;
    }
  }

  private write(preference: ThemePreference): void {
    try {
      this.document.defaultView?.localStorage.setItem(STORAGE_KEY, preference);
    } catch {
      // Ignore: the preference just will not survive a reload.
    }
  }
}
