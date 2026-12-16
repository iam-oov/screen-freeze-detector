import type { Bbox } from './domain.ts';

export interface ZonePrefs {
  name: string;
  bbox: Bbox;
  enabled: boolean;
  soundEnabled: boolean;
  telegramEnabled: boolean;
  photoBbox: Bbox | null;
  topic?: ZoneTopic | null;
  label?: string;
}

export interface ZoneTopic {
  id: number;
  name: string;
}

export interface Prefs {
  threshold: number;
  intervalMs: number;
  consec: number;
  volume: number;
  zones: ZonePrefs[];
}

export interface PreferencesStore {
  load(): Promise<Prefs | null>;
  save(prefs: Prefs): Promise<void>;
}

export class DiskPreferencesStore implements PreferencesStore {
  async load(): Promise<Prefs | null> {
    return (await window.spike.getSettings()) as Prefs | null;
  }
  async save(prefs: Prefs): Promise<void> {
    await window.spike.saveSettings(prefs);
  }
}
