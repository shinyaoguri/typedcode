/**
 * 下のパネルと右のサイドバーの開閉の永続化 (#1442)
 */

/** 枠の開閉の設定 */
export interface LayoutPreferences {
  panelOpen: boolean;
  /** null = まだ自分で開閉していない (画面の幅で決める) */
  sideOpen: boolean | null;
  version: number;
}

const STORAGE_KEY = 'typedcode-verify-layout-preferences';
const CURRENT_VERSION = 1;

const DEFAULTS: LayoutPreferences = { version: CURRENT_VERSION, panelOpen: true, sideOpen: null };

/**
 * localStorage を使用して、開閉の設定を保存・読み込みする。読めない値・壊れた値は、その項目だけ既定にする
 */
export class LayoutPreferencesService {
  static load(): LayoutPreferences {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
      if (typeof parsed === 'object' && parsed !== null) {
        const { version, panelOpen, sideOpen } = parsed as Partial<Record<keyof LayoutPreferences, unknown>>;
        if (version === CURRENT_VERSION) {
          return {
            version: CURRENT_VERSION,
            panelOpen: typeof panelOpen === 'boolean' ? panelOpen : DEFAULTS.panelOpen,
            sideOpen: typeof sideOpen === 'boolean' ? sideOpen : DEFAULTS.sideOpen,
          };
        }
      }
    } catch (e) {
      console.warn('[LayoutPreferencesService] Failed to load preferences:', e);
    }
    return { ...DEFAULTS };
  }

  static save(preferences: LayoutPreferences): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch (e) {
      console.warn('[LayoutPreferencesService] Failed to save preferences:', e);
    }
  }
}
