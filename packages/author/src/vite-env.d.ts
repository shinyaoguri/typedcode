/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * verify の origin (末尾の `/` なし。#857)。「証明を検証」のリンクに使う。vite.config.ts が scripts/app-origins.mjs で
   * 決めて必ず入れる (dev は手元の verify の dev サーバ、build は `VITE_VERIFY_URL` か production の正規の origin)
   */
  readonly VITE_VERIFY_URL: string;
  /** editor の origin (末尾の `/` なし。#1603)。試験を開くリンクに使う。決め方は `VITE_VERIFY_URL` と同じ */
  readonly VITE_EDITOR_URL: string;
}

// Vite Worker imports (app-ui の `monacoConfig.ts` が Monaco の worker を `?worker` で読む)
declare module '*?worker' {
  const workerConstructor: {
    new (): Worker;
  };
  export default workerConstructor;
}

declare module 'monaco-editor/esm/vs/editor/editor.worker?worker' {
  const workerConstructor: {
    new (): Worker;
  };
  export default workerConstructor;
}

declare module 'monaco-editor/esm/vs/language/json/json.worker?worker' {
  const workerConstructor: {
    new (): Worker;
  };
  export default workerConstructor;
}

declare module 'monaco-editor/esm/vs/language/css/css.worker?worker' {
  const workerConstructor: {
    new (): Worker;
  };
  export default workerConstructor;
}

declare module 'monaco-editor/esm/vs/language/html/html.worker?worker' {
  const workerConstructor: {
    new (): Worker;
  };
  export default workerConstructor;
}

declare module 'monaco-editor/esm/vs/language/typescript/ts.worker?worker' {
  const workerConstructor: {
    new (): Worker;
  };
  export default workerConstructor;
}
