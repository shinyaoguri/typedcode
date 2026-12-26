/** Monaco の公開の型に無い内部モジュール。`typingAssist.test.ts` が既定の値を読むのに使うところだけを書く */
declare module 'monaco-editor/editor/common/config/editorOptions' {
  export const EditorOptions: Record<string, { defaultValue: unknown; validate(input: unknown): unknown }>;
}

declare module 'monaco-editor/platform/configuration/common/configurationRegistry' {
  export const Extensions: { Configuration: string };
}

declare module 'monaco-editor/platform/registry/common/platform' {
  export const Registry: {
    as(id: string): { getConfigurationProperties(): Record<string, { default?: unknown } | undefined> };
  };
}
