/** C の構造の変化と実行の時系列を取り出す試作 (#1022)。どのアプリからも参照していない */

export { loadCParser } from './cParser.js';
export type { ConstructKind, ConstructPart, ParsedConstruct, ParsedSource, StructureParser } from './cParser.js';
export { analyzeStructureHistory } from './history.js';
export { formatStructureHistory } from './format.js';
export type {
  EventRange,
  FinalConstruct,
  PartChange,
  PartText,
  ProgramRun,
  RunHistory,
  StructureChange,
  StructureHistory,
  StructureHistoryOptions,
  StructureResult,
} from './history.js';
