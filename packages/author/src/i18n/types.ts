/**
 * Supported locales
 */
export type SupportedLocale = 'ja' | 'en';

/**
 * /author が使う翻訳キーの型 (editor の i18n/types.ts から、author が使う section だけを写した)
 */
export interface TranslationKeys {
  // Index signature for dynamic key access
  [key: string]: unknown;

  common: {
    close: string;
  };

  // beta のビルドの印・注意書き・安定版へのリンク (#1103)
  beta: {
    badge: string;
    message: string;
    openStable: string;
  };

  settings: {
    title: string;
    verifyProof: string;
    licenses: string;
    toggleTheme: string;
    language: string;
  };

  notifications: {
    alreadyRunning: string;
    languageNotExecutable: string;
    languageNotAllowed: string;
    runtimeNotFound: string;
    executionFailed: string;
    codeExecution: string;
    /** 新しい版が別のタブで開かれ、IndexedDB の接続を閉じた (#325) */
  };

  problemExamples: {
    input: string;
    output: string;
    noInput: string;
  };

  author: {
    title: string;
    copy: string;
    statusbar: { app: string; noExamId: string; problems: string };
    /** 文書の表示の切り替え (#796 / #797) */
    views: { edit: string; preview: string; form: string; text: string; studentPreview: string };
    /** 試験の設定 (試験定義のフォーム。#797 / ADR-1445) */
    exam: {
      settings: string;
      openExport: string;
      toc: string;
      sections: {
        basic: string;
        problems: string;
        policy: string;
        seb: string;
        input: string;
        variant: string;
      };
      examId: string;
      examIdHint: string;
      kind: string;
      kindHint: string;
      kindExam: string;
      kindClass: string;
      languages: string;
      languagesHint: string;
      /** 監督コードを使うかどうか (ADR-1624) */
      proctorCodeHint: string;
      proctorCodeRequired: string;
      proctorCodeNone: string;
      adopted: string;
      available: string;
      noAdopted: string;
      noAvailable: string;
      moveUp: string;
      moveDown: string;
      remove: string;
      adopt: string;
      missing: string;
      invalid: string;
      duplicate: string;
      dragHint: string;
      policy: string;
      policyHint: string;
      policyUnset: string;
      policyClassroom: string;
      policyClassroomHint: string;
      policyTakeHome: string;
      policyTakeHomeHint: string;
      seb: string;
      sebHint: string;
      sebNone: string;
      sebImport: string;
      sebMissing: string;
      sebMissingOption: string;
      sebStartHost: string;
      sebStartHostNone: string;
      sebConfigKey: string;
      sebWarnings: string;
      externalText: string;
      externalTextHint: string;
      externalTextUnspecified: string;
      externalTextAllow: string;
      externalTextDeny: string;
      assist: string;
      assistHint: string;
      assistUnspecified: string;
      assistSpecified: string;
      assists: { completion: string; brackets: string; indent: string };
      noteAccommodation: string;
      noteAccommodationClass: string;
      noteSebSeparate: string;
      noteSebOmitsRecording: string;
      variant: string;
      variantHint: string;
      variantInvalid: string;
      invalidDefinition: string;
      openText: string;
      fieldInvalid: string;
      newExamTitle: string;
      newExamLabel: string;
    };
    /** Safe Exam Browser の設定ファイル (#1605)。設定の画面と書き出しで共通 */
    seb: {
      errors: {
        encrypted: string;
        broken: string;
        notSeb: string;
        tooLarge: string;
        unsupportedValue: string;
      };
      warnings: {
        legacyWebview: string;
        contentFilter: string;
        downloads: string;
        uploads: string;
        screenCapture: string;
        startUrl: string;
        urlFilter: string;
      };
    };
    /** ケースファイルのフォーム (#798) */
    cases: {
      heading: string;
      list: string;
      add: string;
      duplicate: string;
      remove: string;
      empty: string;
      name: string;
      public: string;
      publicHint: string;
      match: string;
      matchTrim: string;
      matchExact: string;
      stdin: string;
      stdout: string;
      trailingNone: string;
      trailingCount: string;
      crlfNote: string;
      nameEmpty: string;
      nameDuplicate: string;
      defaultName: string;
      copyName: string;
      publicMark: string;
      exactMark: string;
      invalidDefinition: string;
      openText: string;
      opFailed: string;
    };
    /** 学生プレビュー (#797) */
    preview: {
      note: string;
      problem: string;
      starter: string;
      examples: string;
      loading: string;
      empty: string;
      issuesHeading: string;
    };
    /** 配布のビュー (#797 / ADR-1445) */
    export: {
      heading: string;
      createExam: string;
      openSettings: string;
      kindExam: string;
      kindClass: string;
      problems: string;
      blocked: string;
      reasons: string;
      reasonDirty: string;
      sebWarnings: string;
      buttonExam: string;
      buttonClass: string;
      working: string;
      errorUnknownExam: string;
      errorNoKey: string;
      errorReservedCode: string;
      errorNoPolicy: string;
      errorInvalidVariant: string;
      errorGeneric: string;
      errorDirty: string;
      errorEmpty: string;
      errorNoLanguages: string;
    };
    run: {
      label: string;
      running: string;
      stop: string;
      terminal: string;
      compilerLoading: string;
      loadFailed: string;
    };
    key: {
      heading: string;
      tabExisting: string;
      tabGenerate: string;
      keyIdLabel: string;
      jwkLabel: string;
      jwkHint: string;
      generateIntro: string;
      generateButton: string;
      generateFailed: string;
      privateWarning: string;
      registryEntryLabel: string;
      registryHint: string;
      /** 登録簿に無い keyId を入れている (#1664) */
      unregistered: string;
      downloadPrivate: string;
    };
    /** 教材フォルダの起動画面 (#796) */
    welcome: {
      heading: string;
      intro: string;
      open: string;
      create: string;
      resume: string;
      unsupported: string;
      unavailableDenied: string;
      unavailableMissing: string;
      unavailableError: string;
      openFailed: string;
      opening: string;
      createTitle: string;
      createLabel: string;
      createExists: string;
    };
    /** エクスプローラー (#796) */
    explorer: {
      newFile: string;
      newFolder: string;
      collapseAll: string;
      empty: string;
      heading: string;
      noProblems: string;
      newProblem: string;
      newExam: string;
      refresh: string;
      openOther: string;
      addPart: string;
      assignPart: string;
      missing: string;
      invalid: string;
      definition: string;
      /** 問題ごとの操作「別のフォルダへコピー」(#800) */
      copyProblem: string;
    };
    /** 問題を別の教材フォルダへコピーした結果 (#800) */
    copyProblem: {
      title: string;
      close: string;
      copied: string;
      conflict: string;
      sourceInvalid: string;
      failed: string;
      failedNote: string;
      dirty: string;
      sameFolder: string;
      unsupported: string;
      writtenLabel: string;
      writtenBeforeFailureLabel: string;
      conflictLabel: string;
      dirtyLabel: string;
      failedLabel: string;
    };
    /** 問題定義が参照するファイルの役割 */
    roles: { statement: string; starter: string; hint: string; solution: string; cases: string; material: string };
    /** 「追加」で作るファイルの既定の名前に入れる語 */
    partWords: { starter: string; hint: string; solution: string; material: string };
    /** タブと分割エディタ (#796) */
    editor: {
      save: string;
      saveAll: string;
      split: string;
      closeGroup: string;
      closeTab: string;
      empty: string;
      unsaved: string;
      missing: string;
      runNoFile: string;
      runMaterialsBlocked: string;
    };
    /** タブの右クリックのメニュー (#1576) */
    tabMenu: {
      menu: string;
      closeOthers: string;
      closeRight: string;
      closeSaved: string;
      closeAll: string;
      moveLeft: string;
      moveRight: string;
      moveGroup: string;
      copyPath: string;
      copyFailed: string;
      reveal: string;
      reopen: string;
    };
    /** ファイル名で開く・フォルダ全体の検索・サイドバーとパネルの開閉 (#1512) */
    quickOpen: {
      label: string;
      placeholder: string;
      empty: string;
    };
    search: {
      heading: string;
      placeholder: string;
      matchCase: string;
      results: string;
      summary: string;
      limited: string;
      none: string;
      wholeWord: string;
      regex: string;
      invalidPattern: string;
      toggleReplace: string;
      replacePlaceholder: string;
      replaceOne: string;
      replaceFile: string;
      replaceAll: string;
      replaceLimited: string;
    };
    /** 「すべて置き換える」の確認 (#1577) */
    replaceDialog: {
      title: string;
      body: string;
      bodyEmpty: string;
      unsaved: string;
      confirm: string;
    };
    layout: { sidebar: string; panel: string };
    /** 行のメニューと、その場での名前の変更 (#1508) */
    fileMenu: {
      newProblem: string;
      newExam: string;
      newFile: string;
      newFolder: string;
      cut: string;
      copy: string;
      paste: string;
      folderNameLabel: string;
      menu: string;
      open: string;
      editTitle: string;
      rename: string;
      renameFolder: string;
      detach: string;
      delete: string;
      create: string;
      replace: string;
      titleLabel: string;
      nameLabel: string;
      undo: string;
    };
    /** ファイルの削除の確認 (#1508) */
    deleteDialog: {
      title: string;
      confirm: string;
      note: string;
      dirty: string;
      usedBy: string;
    };
    dialogs: {
      ok: string;
      cancel: string;
      newProblemTitle: string;
      newProblemLabel: string;
      addPartTitle: string;
      assignPartTitle: string;
      roleLabel: string;
      fileNameLabel: string;
      fileLabel: string;
      noFiles: string;
      conflictTitle: string;
      conflictModified: string;
      conflictDeleted: string;
      conflictExists: string;
      conflictChoice: string;
      reload: string;
      overwrite: string;
      unsavedTitle: string;
      unsavedBody: string;
      discard: string;
      closeDirtyBody: string;
      closeDiscard: string;
    };
    /** 落としたファイルと同じ名前のファイルがあるとき (#1509) */
    importDialog: {
      title: string;
      note: string;
      replace: string;
      keep: string;
    };
    /** 新しい名前を断る理由 (#1511) */
    nameErrors: {
      empty: string;
      separator: string;
      slash: string;
      outside: string;
      hidden: string;
      character: string;
      reserved: string;
      trailing: string;
    };
    /** 保存・読み込み・問題の操作の結果の知らせ */
    notices: {
      notText: string;
      moved: string;
      movedMany: string;
      imported: string;
      importFailed: string;
      folderRemains: string;
      moveIntoItself: string;
      saved: string;
      saveFailed: string;
      reloadFailed: string;
      openFailed: string;
      exists: string;
      unknownProblem: string;
      definitionDirty: string;
      definitionInvalid: string;
      alreadyAssigned: string;
      missingFile: string;
      readFailed: string;
      writeConflict: string;
      writeFailed: string;
      deleted: string;
      deletedMany: string;
      detached: string;
      undone: string;
      unknownPart: string;
      changedOutside: string;
      oldRemains: string;
      deleteFailed: string;
      undoChanged: string;
      replaced: string;
      replacedUnsaved: string;
      replaceNone: string;
      undoneReplace: string;
      nothingToUndo: string;
      undoReference: string;
    };
    /** 書き出しを止めた理由 (教材の欠損・重なり) */
    issues: {
      heading: string;
      missingFile: string;
      invalidReference: string;
      invalidDefinition: string;
      unreadableFile: string;
      duplicateId: string;
      duplicateFilename: string;
      materialsInExam: string;
      materialsLanguage: string;
      invalidMaterial: string;
      invalidSeb: string;
    };
    /** 教材ファイル (#1256) が配布物の規則に合わない理由 (書き出し・検証・実行で共通) */
    materials: {
      tooLarge: string;
      tooMany: string;
      duplicate: string;
      reserved: string;
      invalidName: string;
    };
    /** 教員用の一括検証 (#799) */
    verify: {
      explorerAction: string;
      tab: string;
      heading: string;
      empty: string;
      ready: string;
      start: string;
      abort: string;
      runningHint: string;
      stateDone: string;
      stateAborted: string;
      stateStale: string;
      solutionHeader: string;
      verdicts: {
        pending: string;
        running: string;
        match: string;
        mismatch: string;
        runtimeError: string;
        timeout: string;
        unsupported: string;
      };
      reasons: {
        problemInvalid: string;
        noSolutions: string;
        noCases: string;
        missingFile: string;
        readFailed: string;
        casesInvalid: string;
        emptyCases: string;
        terminalBusy: string;
        materialInvalid: string;
      };
      runBlocked: string;
      detail: {
        selectHint: string;
        cellTitle: string;
        expected: string;
        actual: string;
        noLine: string;
        noNewline: string;
        stderr: string;
        exitCode: string;
        exitNone: string;
        modeTrim: string;
        modeExact: string;
        notRun: string;
      };
    };
    /** 解答例の確認の状態とまとめ (#1444)。ツリー・確認のビュー・ステータスバーが使う */
    checks: {
      viewExplorer: string;
      heading: string;
      checkAll: string;
      stop: string;
      checkProblem: string;
      separator: string;
      mismatchCount: string;
      matchCount: string;
      states: {
        unchecked: string;
        running: string;
        match: string;
        mismatch: string;
        blocked: string;
        aborted: string;
        stale: string;
      };
      blocked: {
        noSolutions: string;
        noCases: string;
        noSolutionsOrCases: string;
        missingFile: string;
        problemInvalid: string;
        casesInvalid: string;
        readFailed: string;
        materialInvalid: string;
        unsupportedLanguage: string;
      };
      summary: {
        matches: string;
        failures: string;
        unchecked: string;
        stale: string;
        blocked: string;
        checkedAt: string;
      };
      progress: { running: string; aborted: string };
    };
    /** 教材に足りないもの・読めないものの一覧 (#1444) */
    findings: {
      tab: string;
      panels: string;
      count: string;
      empty: string;
      error: string;
      warning: string;
      open: string;
    };
    token: {
      label: string;
      regenerate: string;
      hint: string;
      /** 監督コードを省いた試験 (ADR-1624) のコードの代わりの表示 */
      omitted: string;
      omittedNotice: string;
      embedPubkey: string;
    };
    result: {
      title: string;
      redownload: string;
      downloadMemo: string;
      proctorCodeLabel: string;
      proctorWarning: string;
      /** 受験者が開けない試験を書き出した (#1664) */
      keyUnregistered: string;
      keyRejected: string;
      keyId: string;
      packageHash: string;
      /** 試験を開くリンク (#1603) */
      linkHeading: string;
      linkHint: string;
      linkHintOmitted: string;
      copyLink: string;
      copySebLink: string;
      /** 貼り付けたときにリンクになる文字 */
      linkText: string;
      linkCopied: string;
      linkCopyFailed: string;
      linkNote: string;
      linkTooLong: string;
    };
    memo: {
      title: string;
      titleOmitted: string;
      generatedAt: string;
      problemFile: string;
      note1: string;
      note2: string;
      note3: string;
    };
  };
}
