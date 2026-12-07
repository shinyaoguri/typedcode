/**
 * Supported Languages Configuration
 * アプリケーション全体で使用する言語定義を一元管理
 */

import { LANGUAGE_FILE_EXTENSIONS } from '@typedcode/shared';

/** 言語ID */
export type LanguageId = 'c' | 'cpp' | 'javascript' | 'typescript' | 'python' | 'html' | 'css' | 'plaintext';

/** 言語定義 */
export interface LanguageDefinition {
  /** 言語ID (Monaco/内部で使用) */
  id: LanguageId;
  /** 表示名 */
  displayName: string;
  /** ファイル拡張子 (ドットなし) */
  fileExtension: string;
  /** コード実行が可能か */
  executable: boolean;
  /** ランタイム表示名 (実行可能な言語のみ) */
  runtimeName?: string;
  /** SVGアイコンが存在するか */
  hasSvgIcon: boolean;
  /**
   * 言語セレクタで新しく選べるか (#953)。false の言語 (html / css) も定義は残す: 復元したタブ・
   * 配ったテンプレートの Monaco 言語と拡張子に要る。別の言語からこの言語へは変えさせない
   */
  selectable: boolean;
}

/**
 * サポートされている全言語の定義
 * UIでの表示順序もこの配列の順序に従う
 */
export const SUPPORTED_LANGUAGES: readonly LanguageDefinition[] = [
  {
    id: 'c',
    displayName: 'C',
    fileExtension: LANGUAGE_FILE_EXTENSIONS.c,
    executable: true,
    runtimeName: 'Clang',
    hasSvgIcon: true,
    selectable: true,
  },
  {
    id: 'cpp',
    displayName: 'C++',
    fileExtension: LANGUAGE_FILE_EXTENSIONS.cpp,
    executable: true,
    runtimeName: 'Clang',
    hasSvgIcon: true,
    selectable: true,
  },
  {
    id: 'javascript',
    displayName: 'JavaScript',
    fileExtension: LANGUAGE_FILE_EXTENSIONS.javascript,
    executable: true,
    runtimeName: 'Browser JS',
    hasSvgIcon: true,
    selectable: true,
  },
  {
    id: 'typescript',
    displayName: 'TypeScript',
    fileExtension: LANGUAGE_FILE_EXTENSIONS.typescript,
    executable: true,
    runtimeName: 'TS Compiler',
    hasSvgIcon: true,
    selectable: true,
  },
  {
    id: 'python',
    displayName: 'Python',
    fileExtension: LANGUAGE_FILE_EXTENSIONS.python,
    executable: true,
    runtimeName: 'Pyodide',
    hasSvgIcon: true,
    selectable: true,
  },
  {
    id: 'html',
    displayName: 'HTML',
    fileExtension: LANGUAGE_FILE_EXTENSIONS.html,
    executable: false,
    hasSvgIcon: true,
    selectable: false,
  },
  {
    id: 'css',
    displayName: 'CSS',
    fileExtension: LANGUAGE_FILE_EXTENSIONS.css,
    executable: false,
    hasSvgIcon: true,
    selectable: false,
  },
  {
    id: 'plaintext',
    displayName: 'Plain Text',
    fileExtension: LANGUAGE_FILE_EXTENSIONS.plaintext,
    executable: false,
    hasSvgIcon: false,
    selectable: true,
  },
] as const;

/** 言語IDから定義を取得 */
export function getLanguageDefinition(id: string): LanguageDefinition | undefined {
  return SUPPORTED_LANGUAGES.find((lang) => lang.id === id);
}

/** ファイル拡張子マッピング (後方互換性のため) */
export const FILE_EXTENSIONS: Record<string, string> = Object.fromEntries(
  SUPPORTED_LANGUAGES.map((lang) => [lang.id, lang.fileExtension])
);

/** 言語セレクタで新しく選べる言語か (#953)。定義に無い言語は選べない */
export function isLanguageSelectable(id: string): boolean {
  return getLanguageDefinition(id)?.selectable ?? false;
}

/** 指定した言語がコード実行可能かどうかを判定 */
export function isLanguageExecutable(id: string): boolean {
  const lang = getLanguageDefinition(id);
  return lang?.executable ?? false;
}
