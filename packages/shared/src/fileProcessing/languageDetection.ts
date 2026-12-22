/**
 * Language detection utilities
 * Platform-agnostic functions for file type detection
 */

import { LANGUAGE_FILE_EXTENSIONS } from './exportNaming.js';

// ============================================================================
// Language detection map
// ============================================================================

/** Extension to language mapping */
const LANGUAGE_MAP: Record<string, string> = {
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.py': 'python',
  '.rb': 'ruby',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.kt': 'kotlin',
  '.swift': 'swift',
  '.cs': 'csharp',
  '.php': 'php',
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.sass': 'sass',
  '.less': 'less',
  '.md': 'markdown',
  '.json': 'json',
  '.xml': 'xml',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.sql': 'sql',
  '.txt': 'plaintext',
};

/**
 * proof の `language` として受け入れる言語 ID の集合 (重複排除)。`LANGUAGE_MAP` が返しうる言語と、editor の対応言語
 * (`LANGUAGE_FILE_EXTENSIONS`)。後者にしか無いのは、拡張子から引けない言語 (p5.js は `.js` = JavaScript と同じ。#1295)。
 *
 * proof 由来の自己申告 `language` を allowlist に落とす `normalizeProofLanguage`
 * (`proofLanguage.ts`) が参照する正本。集合を別に書き起こすと 2 つの表とドリフトして
 * 正当な言語が `'unknown'` に落ちるので、必ずここから導出すること。
 */
export const KNOWN_LANGUAGES: readonly string[] = Object.freeze([
  ...new Set([...Object.values(LANGUAGE_MAP), ...Object.keys(LANGUAGE_FILE_EXTENSIONS)]),
]);

/** Binary file extensions */
const BINARY_EXTENSIONS = [
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.bmp',
  '.ico',
  '.webp',
  '.mp3',
  '.mp4',
  '.wav',
  '.avi',
  '.mov',
  '.webm',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.zip',
  '.tar',
  '.gz',
  '.rar',
  '.7z',
  '.wasm',
  '.o',
  '.a',
  '.lib',
];

// ============================================================================
// Functions
// ============================================================================

/**
 * Get language from file extension
 * @param filename - Filename to check
 * @returns Language identifier
 */
export function getLanguageFromExtension(filename: string): string {
  const ext = filename.toLowerCase().match(/\.[^.]+$/)?.[0] || '';
  return LANGUAGE_MAP[ext] || 'plaintext';
}

/**
 * Check if file is a binary file
 * @param filename - Filename to check
 * @returns True if file is binary
 */
export function isBinaryFile(filename: string): boolean {
  const ext = filename.toLowerCase().match(/\.[^.]+$/)?.[0] || '';
  return BINARY_EXTENSIONS.includes(ext);
}

/**
 * Get file type from filename
 * @param filename - Filename to check
 * @returns File type ('json', 'zip', or 'unknown')
 */
export function getFileType(filename: string): 'json' | 'zip' | 'unknown' {
  if (filename.endsWith('.json')) return 'json';
  if (filename.endsWith('.zip')) return 'zip';
  return 'unknown';
}

/**
 * Check if filename matches proof file pattern
 * @param filename - Filename to check
 * @returns True if file could be a proof file
 */
export function isProofFilename(filename: string): boolean {
  return filename.endsWith('.json');
}
