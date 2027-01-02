import type { TranslationKeys } from '../types';

export const en: TranslationKeys = {
  common: {
    cancel: 'Cancel',
    close: 'Close',
    save: 'Save',
    error: 'Error',
    retry: 'Retry',
    retrying: 'Retrying...',
  },

  app: {
    description: 'A simple code editor',
    preparing: 'Preparing...',
    initializing: 'Initializing...',
  },

  feature: {
    casual: 'Demo',
    class: 'Class',
    assignment: 'Assignment',
    exam: 'Exam',
  },

  beta: {
    badge: 'BETA',
    message: 'Trial version. Use the stable version for coursework you submit.',
    openStable: 'Open the stable version',
  },

  notFound: {
    title: 'This page does not exist',
    body: 'Check that the URL is correct. For a class, assignment, or exam, open the link your instructor gave you.',
    openEditor: 'Open the editor',
  },

  termsNotice: {
    text: 'By using TypedCode, you agree to the Terms of Use.',
    link: 'Terms of Use',
    ok: 'OK',
  },

  scopeNote: {
    text: 'TypedCode does not prove whether the code was copied by hand from another screen or written with outside help.',
  },

  settings: {
    help: 'Documentation',
    verifyProof: 'Verify Proof',
    github: 'GitHub',
    toggleTheme: 'Toggle Theme',
    language: 'Language',
    about: 'About',
    rescue: 'Rescue code (not a proof)',
    resetAll: 'Reset This Mode',
  },

  quickOpen: {
    label: 'Go to file',
    placeholder: 'Type part of a file name',
    empty: 'No matching files.',
  },
  activityBar: {
    toggleTerminal: 'Toggle Terminal',
    toggleLogPanel: 'Toggle Log Panel',
    runCode: 'Run Code (Ctrl+Enter)',
    stopExecution: 'Stop Execution',
    download: 'Download proof (ZIP)',
    settings: 'Settings',
    newTab: 'New Tab',
    loadProblem: 'Load problem',
    toggleExplorer: 'Toggle Explorer',
  },

  explorer: {
    title: 'Explorer',
    newFile: 'New File',
    moreActions: 'More Actions',
    importTemplate: 'Import Template',
    deletedFiles: 'Deleted files',
    resize: 'Resize the Explorer',
    empty: 'No files.',
    closed: 'closed',
    delete: 'Delete "${name}"',
  },

  resetDialog: {
    title: 'Reset This Mode',
    warning: 'This action cannot be undone!',
    scope:
      'The following data in "${mode}" mode (tabs: ${count}) will be permanently deleted. Data in the other modes is kept.',
    scopeWorkspace:
      'The following data in the workspace for "${packageId}" (${mode}, tabs: ${count}) will be permanently deleted. Data in other workspaces and modes is kept.',
    itemTabs: 'Tabs and code in this mode',
    itemLogs: 'Operation logs in this mode',
    itemProofs: 'Typing proofs in this mode',
    itemData: 'Saved data in this mode',
    confirmButton: 'Reset This Mode',
    failed: 'Reset failed. If the same mode is open in another tab, close it, reload this page, and try again.',
  },

  deleteFileDialog: {
    title: 'Delete File',
    warning: '"${name}" will be removed from the list and from your submission.',
    kept: 'The code and its record stay in this browser. You can bring them back from "Deleted files" under "…" in the Explorer.',
    confirm: 'Delete',
  },

  noOpenFile: {
    title: 'No file is open',
    description:
      'Your files are still here and are included in your submission. Choose one from the list to continue recording it.',
    openList: 'Open the file list',
  },

  processingDialog: {
    title: 'Generating Hash Chain...',
    description: 'Please wait while the PoSW (Proof of Sequential Work) calculation completes.',
    status: 'Processing: ${count} pending',
    statusWithProgress: 'Processing: ${count} pending (${processed}/${total} done)',
  },

  clangDialog: {
    title: 'Preparing C Compiler...',
    description: 'The compiler needs to be downloaded on first use.',
    preparing: 'Starting the runtime...',
    downloading: 'Downloading the compiler...',
    loading: 'Loading the compiler...',
    checking: 'Checking that the compiler works...',
    stepDownload: 'Download and unpack',
    stepLoad: 'Load',
    stepCheck: 'Check that it works',
    downloadProgress: '${percent}% of about ${size} MB',
    downloadReceived: '${received} MB received (uncompressed; total unknown)',
    failedTitle: 'Could not download the compiler',
    failedHttp: 'The server did not respond (HTTP ${status}).',
    failedNetwork: 'Could not connect. Check your network connection.',
    failedInterrupted: 'The download was interrupted.',
    failedHint: 'Your code and its record are kept. Retry now, or go back to editing and press Run again later.',
    retry: 'Retry',
    back: 'Back to editing',
  },

  verification: {
    title: 'Human Verification',
    stepPrepare: 'Preparing verification system',
    stepChallenge: 'Verify you are human',
    stepVerify: 'Verifying on server',
    networkError: 'Network Error',
    retryAttempt: 'Retry ${current}/${max}',
    retryCountdown: 'Retrying in ${seconds} seconds...',
  },

  terms: {
    title: 'Terms of Service',
    intro: 'Please review the following before using TypedCode.',

    // Operation Logging
    operationLogTitle: 'Operation Logging',
    operationLogDesc: 'The following operations are recorded in detail to generate typing proofs.',
    operationLogDetailHeading: 'Information recorded:',
    operationLogKeystrokes:
      'Key input: Press/release timing, key codes, modifier key states (Shift, Ctrl, Alt, Meta), dwell time',
    operationLogCursor:
      'Cursor operations: Cursor position movement, text selection range changes, selection direction (left/right)',
    operationLogMouse: 'Mouse operations: Mouse cursor coordinates (sampled every 100ms)',
    operationLogContent: 'Content changes: Character insertion/deletion, change position, change content',
    operationLogClipboard: 'External input: Paste operations, drag & drop, number of characters input',
    operationLogSearch:
      'Search and replace: The search text and replacement text you used, search options, number of matches',
    operationLogWindow: 'Window state: Window size, focus state, tab active state, network connection state',
    operationLogNote:
      'These operations are recorded with timestamps and linked via SHA-256 hash chain. Each event includes the hash of the previous event, enabling tamper detection.',

    // Hash Chain and Proof
    hashChainTitle: 'Hash Chain and Proof',
    hashChainDesc:
      'TypedCode constructs a cryptographic hash chain to prove the integrity and order of operation logs.',
    hashChainDetailHeading: 'How proof works:',
    hashChainSha256:
      "SHA-256 Hash: Each operation event is hashed together with the previous event's hash, creating a chain",
    hashChainCheckpoint:
      'Checkpoints: Checkpoints are created at regular intervals to mark proof segments. When a server signature is received, its receipt is recorded as well',
    hashChainPosw:
      'Proof of Sequential Work (PoSW): In tabs that started recording in an earlier format, a sequential computation is run for each operation event and its result is included in the proof. This computation runs in a Web Worker in the background. Other tabs do not run it',
    hashChainFingerprint:
      'Browser fingerprint: Proof files include the following browser environment information — user agent, language settings (list of preferred languages), platform, number of CPU cores, device memory, screen (resolution, color depth, pixel ratio), timezone (UTC offset), GPU vendor and renderer names, whether cookies are enabled, Do Not Track setting, and number of touch points. Canvas rendering output and the list of installed fonts are not collected',
    hashChainSeb:
      'Safe Exam Browser (SEB) record: If you open an exam, class or assignment that requires SEB inside SEB, the proof includes a record, signed by the server with the time, of the page URL and hashes calculated from that URL and the SEB settings. If you open it outside SEB, the proof includes the fact that it was opened outside',
    hashChainNote:
      'This mechanism allows third parties to verify that the recorded sequence of edits has not been altered afterwards.',

    // Bot Detection
    botDetectionTitle: 'Bot Detection',
    botDetectionDesc:
      '<a href="https://www.cloudflare.com/products/turnstile/" target="_blank" rel="noopener noreferrer">Cloudflare Turnstile</a> is used to verify you are human and to deter fraudulent proof generation by automation tools or bots.',
    botDetectionDetailHeading: 'Verification timing:',
    botDetectionInit: 'File creation: Human verification when creating a new tab',
    botDetectionExport: 'Proof export: Final verification immediately before file output',
    botDetectionNote:
      'Turnstile verification results are validated on the server, and only successful verifications are recorded as "human verified" in proof files.',

    // Data Storage
    dataStorageTitle: 'Data Storage',
    dataStorageDesc:
      '<strong>Your code, keystrokes and personal information are never sent, and all data is stored only in your browser\'s local storage (IndexedDB). The only things sent to the TypedCode server are the Turnstile token for human verification; for timestamping, the session ID, a hash of the device fingerprint, and hash-chain values with their timestamps; and, for the Safe Exam Browser (SEB) record in exams, classes and assignments that require SEB, the page URL and hashes calculated from that URL and the SEB settings.</strong> In addition, Cloudflare aggregates information for web analytics (see "Privacy and Considerations").',
    dataStorageDetailHeading: 'Data stored:',
    dataStorageCode: 'Editor content: Source files of code you create',
    dataStorageEvents: 'Operation logs: All keystroke, cursor movement, and external input event data',
    dataStorageHash: 'Hash chain: Cryptographic hash data for proofs',
    dataStorageScreenshots: 'Screenshots: Periodically captured screen images',
    dataStorageSettings: 'Settings: Language, theme preferences, and terms acceptance state',
    dataStorageNote:
      'This data persists even when you close the browser, but can be completely deleted by clearing browser data or using the "Reset This Mode" function. To save proof data, be sure to download files using the export function.',

    // Screen Capture
    screenCaptureTitle: 'Screen Capture',
    screenCaptureDesc:
      'To enhance typing proof reliability, the Screen Capture API is used to periodically take screenshots.',
    screenCaptureDetailHeading: 'About capture:',
    screenCapturePermission:
      'Screen sharing permission: A browser screen sharing dialog will appear on first launch. Please select "Entire Screen"',
    screenCaptureInterval: 'Periodic capture: Screenshots are automatically taken every 30 seconds',
    screenCaptureFocus:
      'Leaving and returning: Screenshots are also taken right after focus leaves the editor, every 5 seconds while it is away, and when you return to the editor',
    screenCaptureHash: 'Hashing: Captured images are hashed with SHA-256 and linked to proof data',
    screenCaptureStorage:
      '<strong>Local storage</strong>: Image data is stored only in the browser and never sent to servers',
    screenCaptureNote:
      'If you stop screen sharing, you cannot continue working in the editor. To resume, you must grant screen sharing permission again.',

    // Proof File Export
    exportTitle: 'Proof File Export',
    exportDesc: 'Created proof data can be downloaded in JSON or ZIP format.',
    exportDetailHeading: 'Export contents:',
    exportJson:
      'Proof file (.json): Complete proof data including operation logs, hash chain, PoSW data (only for tabs that run PoSW), browser fingerprint, and human verification results',
    exportScreenshots: 'Screenshots (.jpg): Captured screen images',
    exportManifest: 'Manifest: Hash values of screenshots and correspondence with proof data',
    exportReadme: 'README file: Instructions for verifying the proof',
    exportNote:
      'Exported files can be verified with the TypedCode Verify application. You can choose between JSON output with proof data only, or ZIP output including screenshots.',

    // Privacy and Considerations
    privacyTitle: 'Privacy and Considerations',
    privacyDesc: 'Please review what information TypedCode collects and how proof data is handled.',
    privacyDetailHeading: 'About collected information:',
    privacyBrowserInfo:
      'Only commonly available browser environment information (the items listed under "Browser fingerprint" in "Hash Chain and Proof") is used. No personal information such as names or email addresses is collected',
    privacyTypedContent:
      'However, all code content entered in the editor is recorded. The search text and replacement text used to search and replace in the code are also recorded',
    privacyScreenshots:
      'During screen sharing, the entire screen is saved as screenshots, so content from other applications or windows displayed on screen may also be recorded',
    privacyLocalOnly:
      '<strong>All this data is stored only in your browser and is never sent to external servers</strong>',
    privacyAnalytics:
      'Web analytics and connection information: Cloudflare Web Analytics is used to understand page loading speed and usage. Cloudflare aggregates the URL of the page you opened, the referrer, country, browser, operating system, device type, and page load times. Your IP address also reaches Cloudflare, as with any web connection. Your code and operation logs are not included',
    privacyExportWarning:
      "If you export and submit proof data to third parties, you do so at your own responsibility. Please check the recipient's terms and privacy policy regarding data handling",
    privacyNote:
      'Exported proof data includes your typed content and screenshots. Please review the contents before submission and ensure no confidential information is included.',

    agreeCheckbox: 'I understand and agree to the above',
    agreeButton: 'Agree and Start',
  },

  // 画面の上端の 1 行の帯 (#1559)
  notices: {
    more: '${count} more',
    details: 'Details',
    brief: {
      saveFailed: 'Your answer is not being saved. Keep this page open and save your code to a file.',
      sebOutside: 'This is open outside Safe Exam Browser. You can keep working.',
      externalTextInserted: 'Text from outside was added to your answer. Undo (Ctrl / Cmd + Z) removes it.',
      externalTextRefused: 'Pasting or dropping text from outside is turned off. Tell the proctor if you need help.',
      inputConditionsUnknown:
        'The input conditions for this exam can’t be checked. You can keep editing and submitting.',
    },
  },
  screenCapture: {
    requesting: 'Requesting screen share permission...',
    permissionDenied: 'Screen share permission denied',
    notSupported: 'Screen capture is not supported in this browser',
    captured: 'Screenshot captured',
    capturedPeriodic: 'Periodic screenshot captured',
    capturedFocusLost: 'Screenshot captured after focus lost',
    capturedFocusRegained: 'Screenshot captured on return to the editor',
    capturedManual: 'Manual screenshot captured',
    lockTitle: 'Screen sharing stopped',
    lockDescription: 'Screen sharing of the entire screen is required to use TypedCode.',
    resumeButton: 'Resume screen sharing',
    guideText: 'Click <strong>"Hide"</strong> on the dialog<br>shown below',
    guideHint: 'Click to dismiss',
    // Error dialog
    errorTitle: 'Screen Share Error',
    errorUnknown: 'An unknown error occurred',
    errorNotAllowed: 'Screen sharing was not permitted',
    errorNotAllowedDesc: 'User denied screen sharing or it was blocked by browser settings.',
    errorNotSupported: 'Screen Capture API is not supported',
    errorNotSupportedDesc: 'Your browser does not support the screen capture feature.',
    errorNotReadable: 'Could not read the screen',
    errorNotReadableDesc: 'Screen capture failed at the hardware or OS level.',
    errorOverconstrained: 'Cannot satisfy the specified constraints',
    errorOverconstrainedDesc: 'The requested screen sharing settings are not supported.',
    errorAborted: 'Screen sharing was aborted',
    errorAbortedDesc: 'An unexpected error occurred during screen sharing.',
    errorSecurityError: 'Security Error',
    errorSecurityErrorDesc: 'Screen sharing was blocked by security policy. Please ensure you are using HTTPS.',
    errorOutOfMemory: 'Out of Memory',
    errorOutOfMemoryDesc: 'Screen sharing could not start due to insufficient browser memory.',
    errorMonitorRequired: 'Please select the entire screen',
    errorMonitorRequiredDesc:
      'TypedCode requires sharing the entire screen. Please select the entire screen, not a window or tab.',
    errorStorageInitFailed: 'Storage initialization failed',
    errorStorageInitFailedDesc: 'Could not prepare storage for screenshots. Please check browser storage capacity.',
    // Error solutions
    solutionTitle: 'Solutions',
    solutionRefresh: 'Refresh the page',
    solutionCloseOtherTabs: 'Close other tabs and windows to free up memory',
    solutionCheckPermissions: 'Check screen sharing permissions in browser settings',
    solutionUseChrome: 'Use Chrome or Edge browser',
    solutionSelectMonitor: 'Select from the "Entire Screen" tab in the screen sharing dialog',
    solutionClearBrowserData: 'Clear browser cache and data',
    solutionRestartBrowser: 'Restart your browser',
    solutionCheckHttps: 'Ensure you are using HTTPS connection',
    solutionFreeMemory: 'Close unused applications to free up memory',
    // Screen share choice dialog
    choiceTitle: 'Screen Sharing Settings',
    choiceDescription: 'TypedCode uses screen capture to enhance proof reliability.',
    startScreenShare: 'Start Screen Sharing',
    startScreenShareDesc: 'Recommended: Ensures highest trust level',
    useWithoutScreenShare: 'Use Without Screen Sharing',
    useWithoutScreenShareDesc: 'Warning: Proof trust level will be reduced',
    // Opt-out confirmation dialog
    optOutConfirmTitle: 'Continue Without Screen Sharing',
    optOutConfirmDescription: 'Using without screen sharing means:',
    optOutWarning1: 'Proof trust level will be reduced (warnings shown during verification)',
    optOutWarning2: 'The opt-out will be recorded in the hash chain',
    optOutWarning3: 'You can enable screen sharing later',
    optOutConfirm: 'I Understand',
    // Opt-out banner
    optedOutBanner: 'Running without screen sharing',
    enableScreenShare: 'Enable Screen Sharing',
    // Continue without screen share (lock overlay)
    continueWithoutButton: 'Continue Without Screen Sharing',
  },

  statusBar: {
    recording: 'Recording',
    events: 'events',
    line: 'Ln',
    column: 'Col',
    synced: 'Synced',
    syncing: 'Syncing...',
    pending: 'Pending',
    degraded: 'Partially saved',
    failed: 'Save failed',
    selectLanguage: 'Select language',
    proofStatusTitle: 'Typing proof status',
    eventCountTitle: 'Total events recorded',
    clockTitle: 'Current date and time',
    hashTitle: 'Current hash chain',
    syncTitle: 'IndexedDB sync status',
    cursorPositionTitle: 'Cursor position',
  },

  tabs: {
    verifiedTooltip: 'Verified',
    failedTooltip: 'Verification Failed',
    failureTimeout: 'Timeout',
    failureNetworkError: 'Network Error',
    failureChallengeFailed: 'Challenge Failed',
    failureTokenFailed: 'Token Verification Failed',
    failureUnknown: 'Unknown Error',
  },

  notifications: {
    authRunning: 'Running human verification...',
    authFailed: 'Authentication failed. Please try again.',
    authFailedReload: 'Authentication failed. Please reload the page.',
    newTabCreated: 'New tab created',
    defaultLanguageUnavailable:
      'The programming language in the link cannot be used. New files will be created in ${language}.',
    pasteDetected: 'External Paste (${length} characters)',
    internalPasteDetected: 'Internal Paste (${length} characters)',
    dropDetected: 'Drop (${length} characters)',
    copyDetected: 'Copy (${length} characters)',
    gettingDeviceInfo: 'Getting device info...',
    initializingEditor: 'Initializing editor...',
    noActiveTab: 'No active tab',
    alreadyRunning: 'Code is already running',
    languageNotExecutable: '${language} cannot be executed',
    languageNotAllowed: '${language} is not allowed in this exam',
    languageNotSelectable: '${language} can no longer be selected (existing files still open)',
    workspaceMoveFailed:
      'The problems were not opened because your current work could not be saved. Your work is still on this page. Check the free storage space of your browser and load the file again.',
    classMaterialsSaveFailed:
      'The problems were not opened because the distributed materials could not be saved. Your work is still on this page. Check the free storage space of your browser and load the file again.',
    classMaterialsUnavailable: {
      unreadable: 'The program was not run because the material ${name} cannot be read from this browser.',
      'sha256-mismatch': 'The program was not run because the material ${name} differs from the distributed one.',
      others: ' ${count} more materials cannot be passed either.',
      reload:
        ' Load the distributed problem file (.tcclass) again with "Load problem". Your code and recording stay as they are.',
    },
    examPackageChanged:
      'Your previous recording was resumed. The problem package you chose differs from the exam in this recording, which continues with its original problems.',
    runtimeNotFound: 'Runtime for ${language} not found',
    executionFailed: 'Code execution failed',
    compilationStarted: 'Compiling...',
    executionStarted: 'Running...',
    codeExecution: 'Code execution: ${filename}',
    storageVersionChange: 'A newer version was opened in another tab. Reload this tab to keep saving.',
    storageConnectionLost:
      'Lost the connection to storage (IndexedDB). Reload the page, or save your code with "Rescue code".',
    storageFull:
      'Could not save. The disk may be almost full. Save your code with "Rescue code" and free up disk space.',
  },

  selfReview: {
    title: 'Pre-submission review',
    lead: 'A summary of your working process. The export contains your full edit history, and graders see this same summary.',
    duration: 'Duration',
    edits: 'Edits (+/-)',
    runs: 'Runs',
    pauses: 'Long pauses',
    files: 'Files in the ZIP (${count})',
    fileClosed: 'tab closed',
    noteLabel: 'Reflection note (optional)',
    notePlaceholder: 'What you tried, where you got stuck, what you referenced…',
    noteHint:
      'The note is recorded tamper-evidently like your edit history and shown to graders. You can submit without one.',
    cancel: 'Cancel',
    proceed: 'Continue to export',
    recorded: 'Reflection note recorded',
  },

  export: {
    preAuthFailed: 'Pre-export verification failed',
    cancelled: 'Export cancelled',
    zipSuccessVerified:
      'ZIP downloaded. Proofs verified: ${count}, all OK (not compared with the source files or images)',
    verifyFailed: 'Warning: a proof did not pass verification (the ZIP was downloaded)',
    verifyUnavailable: 'ZIP downloaded, but the proofs could not be verified because of an error',
    classOutputsOmitted:
      '${message}. The run outputs of ${files} are not in the ZIP: they go over 5 MiB in total (their names and sizes are in attachments.json)',
    zipFailed: 'ZIP export failed',
    noTabs: 'There are no tabs to download',
    rescueSuccess: 'Code rescued (${count} tabs; this is not a proof)',
    rescueJsonFallback: 'Could not build a ZIP, so the code was rescued as a single JSON file (not a proof)',
    rescueFailed: 'Could not create the rescue file. Tried to download each readable source file separately',
    progressTitle: 'Preparing files...',
    phaseVerification: 'Human verification',
    phasePreparing: 'Preparing data',
    phaseScreenshots: 'Collecting screenshots',
    phaseGenerating: 'Generating ZIP file',
    statusVerification: 'Verifying you are human...',
    statusPreparing: 'Preparing data...',
    statusScreenshots: 'Collecting screenshots...',
    statusGenerating: 'Generating ZIP file...',
    statusComplete: 'Complete',
    statusDraining: 'Recording your keystrokes... (${count} left)',
    queueNotDrained:
      'Export cancelled because your keystrokes are still being recorded (a proof that omits them cannot be verified). Your code is untouched — please wait a few seconds and download again.',
  },

  terminal: {
    title: 'TypedCode Terminal',
    cRuntime:
      'C Runtime (Clang/WASM)\nUses Clang compiler running on WebAssembly.\nSome standard library functions are limited.',
    cppRuntime:
      'C++ Runtime (Clang/WASM)\nUses Clang compiler running on WebAssembly.\nC++17 compliant. Some STL features are limited.',
    jsRuntime:
      'JavaScript Runtime\nExecutes directly in the browser JavaScript engine.\nWeb APIs (DOM, etc.) are not available.',
    tsRuntime:
      'TypeScript Runtime\nTranspiles TypeScript in real-time and executes.\nRuns in the browser JavaScript engine.',
    pythonRuntime:
      'Python Runtime (Pyodide)\nPython interpreter running on WebAssembly.\nMajor packages like NumPy are available.',
    p5Runtime:
      'p5.js Runtime\nDraws next to the terminal and keeps running until you stop it.\nImages and JSON added to "Input files" in the Explorer can be read with loadImage and loadJSON.\nLoading sounds and network access are not available.',
    notAvailable: 'Terminal is not available for this language.\nSupported: C, C++, JavaScript, TypeScript, Python',
    runHint: 'Press Ctrl+Enter or click Run to execute code',
    resetRuntime: 'Reset Runtime',
    runtimeResetComplete: 'Runtime reset complete.',
    runtimeResetting: 'Resetting runtime...',
    endInput: 'End input',
    endInputTitle: 'End input (send EOF; same as Ctrl+D on an empty line)',
    drawing: 'Drawing',
    closeDrawing: 'Stop and close the drawing',
  },

  shell: {
    hint: 'Type commands after the $ below. Example: gcc ${file} -o main, then ./main (type help for a list)',
    help: `Commands you can use
  gcc main.c           compile (creates a.out)
  gcc main.c -o main   name the program main
  gcc -c add.c         create add.o without linking
  ./main               run your program
  ./main < in.txt      read in.txt instead of the keyboard
  ./main > out.txt     write to out.txt instead of the screen
  ls, cat, rm          list, show, and delete files
  pwd, echo, clear     current folder, print text, clear the screen
Keys: Up for the previous command, Tab to complete a name, Ctrl+C to stop, Ctrl+D to end input`,
    unsupportedCommand: '${name}: not available in this terminal. Type help to see the commands you can use',
    unsupportedSyntax: '"${token}" is not available in this terminal',
    redirectOnlyPrograms: '< and > only work when you run your own program, such as ./main',
    cplusplusUnsupported: 'C++ cannot be compiled with a command. Press Run in a C++ tab instead',
    singleFolder: 'There is only one folder, /workspace, so you cannot move to another one',
    sourceProtected:
      '${name}: this source is open in the editor, so commands cannot overwrite or delete it. Use another name, or change it in the editor',
    materialProtected: '${name}: commands cannot delete files that were handed out or written by a run',
    needsDotSlash: 'To run a program in the current folder, type ./${name}',
  },

  drawing: {
    saveImage: 'Save image',
    noCanvas: 'There is no drawing to save yet. Press "Save image" after the sketch has started to draw.',
    saveTimeout:
      'The image could not be saved because the sketch did not respond. Check that it has no endless loop. The sketch is still running.',
    saveFailed: 'The image could not be saved. Check that the canvas is not too large. The sketch is still running.',
    saveUnsupported:
      '$ save() and saveCanvas() cannot save files here. To save the drawing, use the "Save image" button above it.',
  },

  logViewer: {
    position: 'Position: L${line}:C${column}',
    rangeLength: 'Range length: ${length}',
    deleted: 'Deleted: ${count} chars',
    inserted: 'Inserted: ${count} chars',
    direction: 'Direction: ${direction}',
    multiLine: 'Multi-line',
    contentChange: 'Content Change',
    cursorMove: 'Cursor Move',
    selectionChange: 'Selection Change',
    externalInput: 'External Input',
    editorInit: 'Editor Init',
    snapshot: 'Snapshot',
    mouseOperation: 'Mouse Operation',
    rangeSelection: 'Range Selection',
    characterInput: 'Character Input',
    codeExecStart: 'Run (start)',
    codeExecResult: 'Run: ${outcome}',
    outcomeSuccess: 'success',
    outcomeFailure: 'failure',
    outcomeError: 'error',
    outcomeAborted: 'aborted',
    outcomeTimeout: 'timeout',
    codeExecFile: 'file: ${file}',
    codeExecExit: 'exit: ${code}',
    codeExecElapsed: 'elapsed: ${ms}ms',
    reflectionNote: 'Reflection note',
    languageSet: 'Language: ${language}',
  },

  events: {
    keyDown: 'Key Down: ${key}',
    keyUp: 'Key Up: ${key}',
    dwellTime: 'Dwell time: ${time}ms',
    tabActive: 'Tab became active',
    tabInactive: 'Tab became inactive',
    windowFocused: 'Window focused',
    windowBlurred: 'Window lost focus',
    windowResize: 'Window resize: ${width}x${height}',
    initialWindowSize: 'Initial window size: ${width}x${height}',
    networkOnline: 'Network status changed: Online',
    networkOffline: 'Network status changed: Offline',
    initialNetworkState: 'Initial network state: ${state}',
    environmentProbe: 'Environment probe (webdriver: ${webdriver})',
    online: 'Online',
    offline: 'Offline',
    mousePosition: 'Mouse position: (${x}, ${y})',
    paste: 'External Paste: ${length} chars',
    drop: 'Drop: ${length} chars',
    selectionClear: 'Selection cleared',
    selectionCount: '${count} chars selected',
    terminalInput: 'Terminal input',
    screenShareStart: 'Screen sharing started',
    screenShareStop: 'Screen sharing stopped',
    screenShareResumed: 'Screen sharing resumed',
    screenShareOptOut: 'Screen sharing opt-out selected',
    screenshotFailed: 'A screenshot could not be taken',
    sebAbsent: 'Opened outside Safe Exam Browser',
    sebAttestation: 'The server signed the setting value read from Safe Exam Browser',
    sessionResumed: 'Session resumed (after reload)',
  },

  operations: {
    input: 'Input',
    enter: 'Enter',
    delete: 'Delete',
    multiCharDelete: 'Multi-char Delete',
    tab: 'Tab',
    imeInput: 'IME Input',
    multiLineChange: 'Multi-line Change',
    paste: 'Paste',
    drop: 'Drop',
    bulkDelete: 'Bulk Delete',
    undo: 'Undo',
    redo: 'Redo',
    replace: 'Replace',
    internalPaste: 'Internal Paste',
  },

  about: {
    appVersion: 'App Version',
    proofVersion: 'Proof Format',
    storageVersion: 'Storage Format',
    commit: 'Commit',
    lastUpdate: 'Last Update',
    buildDate: 'Build Date',
    viewOnGithub: 'View on GitHub',
    licenses: 'Open-source licenses',
  },

  duplicateInstance: {
    title: 'TypedCode is already running',
    description:
      'TypedCode uses screen sharing and cannot run in multiple tabs or windows simultaneously. TypedCode is already running in another tab or window.',
    hint: 'Please return to the existing tab or close this one.',
    closeThisTab: 'Close this tab',
  },
  instanceConflict: {
    title: 'This session was resumed in another tab',
    description:
      'Another tab or window is continuing the same record. To keep the record consistent, recording and saving have stopped in this tab. Edits made here will not be saved.',
    hint: 'If this tab has code that the other tab does not, rescue it first, then close this tab and continue in the other one.',
    rescue: 'Rescue the code in this tab',
    closeThisTab: 'Close this tab',
  },

  bootFailure: {
    title: 'TypedCode could not start',
    description: 'An error occurred during startup. Your saved data has not been deleted. Please reload the page.',
    blockedHint: 'An older version of TypedCode is open in another tab. Close the other TypedCode tabs, then reload.',
    reload: 'Reload',
    detail: 'Error details',
  },

  storageLow: {
    title: 'Free disk space may be running low',
    description:
      'TypedCode saves your work record on this computer. It tried to write about ${size}MB and could not, so free disk space may be running low. If you continue, saving may stop partway through.',
    hint: 'Delete files you no longer need to free up space, then press "Check again".',
    continue: 'Continue anyway',
    retry: 'Check again',
  },

  unsupportedBrowser: {
    title: 'Unsupported Browser',
    description: 'TypedCode only works in Chromium-based browsers such as Chrome and Edge.',
    untestedNote:
      'Other browsers, such as Safari and Firefox, cannot record proofs because recording (screen capture, IME input, and so on) has not been tested on them.',
    hint: 'Please access using one of the following browsers:',
  },

  welcome: {
    title: 'TypedCode',
    tagline: 'Typing Proof Editor',
    startSection: 'Start',
    newFile: 'New File',
    importTemplate: 'Import Template',
  },

  idleTimeout: {
    warningTitle: 'Continue working?',
    warningMessage: 'The window has been out of focus for a while. Recording will be paused if there is no response.',
    countdownLabel: 'until recording pauses',
    continueButton: 'Continue working',
    suspendedTitle: 'Recording Paused',
    suspendedMessage: 'Keystroke and screenshot recording has been paused due to extended inactivity.',
    suspendedHint: 'Click the button below to resume recording.',
    resumeButton: 'Resume Recording',
    titleFlash: '⚠️ Action required',
  },

  template: {
    confirmTitle: 'Import Template',
    templateName: 'Template Name',
    fileCount: 'File Count',
    author: 'Author',
    description: 'Description',
    filesToCreate: 'Files to Create',
    warningExistingTabs:
      'All current files, including closed ones, will be removed from the list and from your submission. You can bring them back from "Deleted files" under "…" in the Explorer.',
    import: 'Import',
    importing: 'Importing template...',
    success: 'Created ${count} files',
    partialSuccess: 'Created ${count} files (with some errors)',
    error: 'Failed to import template',
    readError: 'Failed to read file',
    invalidFormat: 'Invalid template format',
    unnamedTemplate: 'Unnamed Template',
    dropTitle: 'Drop Template',
    dropHint: 'Drop a YAML file here to import',
  },

  sessionRecovery: {
    title: 'Previous Session Found',
    message: 'Your previous session data has been saved. Would you like to resume?',
    lastActive: 'Last Active',
    tabs: 'Files',
    eventCount: '${count} events',
    warning: 'Selecting "New Session" will delete all data from your previous session.',
    resume: 'Resume',
    startFresh: 'New Session',
    resuming: 'Resuming session...',
    clearing: 'Clearing data...',
    warningKeep: 'If you choose "New Session", you can keep your previous files or delete them permanently.',
    freshMessage: 'What should happen to the files of your previous session?',
    keepHint:
      '"Keep previous files" keeps your previous files and records in this browser. You can reopen them from "Deleted files" under "…" in the Explorer.',
    deleteHint:
      '"Delete permanently" deletes all code, records and screenshots of the previous session. This cannot be undone. Choose this on a shared computer.',
    keepPrevious: 'Keep previous files',
    deleteAll: 'Delete permanently',
    back: 'Back',
    starting: 'Starting a new session...',
  },

  closedTabs: {
    title: 'Deleted files',
    description:
      'Files you deleted, and files set aside when a template was imported or a new session was started. Their code and records are kept in this browser but are not in your submission. Reopen one to put it back and continue recording it.',
    empty: 'There are no deleted files.',
    itemMeta: '${language} · ${count} events · removed ${time}',
    reopen: 'Reopen',
    close: 'Close',
    loadFailed: 'Could not load the deleted files.',
    reopenFailed: 'Could not reopen the file.',
  },

  // Original code that did not match the proof on restore (#413)
  unprovenContent: {
    title: 'Some edits were not recorded in the proof',
    message:
      'Edits that were still being processed when the page closed are not in the proof, so the editor shows the version recorded in the proof. The original code is kept, and you can compare it or download it.',
    messageSequenceGap:
      'Part of the saved record was missing, so the record was cut just before the missing part and the editor shows the version at that point. The code written after that point is kept, and you can compare it or download it. You can keep writing in this tab (new input is recorded as a continuation of the shortened record).',
    messageRetiredSpec:
      'This tab was recorded in a format that is no longer supported, so its record cannot be continued. The editor starts from an empty file with a new record. The code you had written has been kept, and you can view or download it.',
    tabSummary: '${filename}: original ${original} chars → proof ${chain} chars',
    showDiff: 'Show diff',
    download: 'Download original code',
    diffLabel: 'Left: version in the proof (editor content) / Right: original code (read-only)',
    note: 'The original code is also included in the rescue file (not a proof). Retype any part you need in the editor.',
    close: 'Close',
  },

  // Exam mode (ADR-0006 / ADR-0008)
  exam: {
    problemPlaceholder: 'Exam mode. The problem will appear in this panel (problem distribution coming later).',
    problemUnavailable:
      'The problem statement could not be loaded. You can keep editing and submitting your answer. Ask the proctor for the problem statement.',
    fullscreenWarning: 'You are outside fullscreen. Recording continues, but this state is logged in your exam record.',
    sebOutsideWarning:
      'These problems are meant to be opened in Safe Exam Browser, but they are open outside it. You can keep working and recording continues, but your record will show that they were opened outside Safe Exam Browser.',
    inputConditions: {
      sebRequired: 'This exam is taken in Safe Exam Browser.',
      externalTextDenied:
        'Pasting or dropping text from outside is turned off for this exam. You can still copy and paste within your answer.',
      externalTextAllowed:
        'Pasting and dropping text from outside is allowed for this exam. What you paste is recorded in your proof.',
      assistOff: 'These typing aids are turned off: ${items}',
      assist: { completion: 'completion', brackets: 'auto-closing brackets', indent: 'auto-indent', separator: ', ' },
      unknown:
        'The input conditions for this exam (pasting and typing aids) can’t be checked. The editor continues as if none were set. You can keep editing, saving and submitting.',
    },
    // 試験中に条件と合わない状態が続くとき (#1326 / ADR-1027)
    consultation: {
      externalTextRefused:
        'Pasting or dropping text from outside is turned off for this exam. If an assistive tool is not working, tell the proctor. You can keep editing.',
      externalTextInserted:
        'Text from outside was added to your answer. Use undo (Ctrl / Cmd + Z) to remove it. You can keep editing.',
      saveFailed:
        'Your answer is not being saved. Keep this page open, save your code to a file with “Rescue code”, and tell the proctor. You can keep editing.',
      savedHere: 'Your answer is saved on this device.',
      recheck: 'Check again',
      unchanged: 'Checked again at ${time}. Nothing has changed.',
      details: 'Details for the proctor',
      dismiss: 'Close',
      whatHappened: 'What happened',
      reasons: {
        'seb-outside': 'An exam meant for Safe Exam Browser is open outside it',
        'external-text-inserted': 'Text from outside was added to the answer',
        'external-text-refused': 'Pasting or dropping text from outside was turned down repeatedly',
      },
      when: 'When',
      lastSaved: 'Last saved',
      notSavedYet: 'Not yet since this page was opened',
      examName: 'Exam name',
      copy: 'Copy',
      copied: 'Copied.',
      copyFailed: 'Could not copy. Show this screen to the proctor.',
    },
    enterFullscreen: 'Enter fullscreen',
    fsEntered: 'Entered fullscreen',
    fsExited: 'Exited fullscreen',
    fsDenied: 'Fullscreen request denied',
    fsUnavailable: 'Fullscreen unavailable',
    submitNote: 'When you finish: 1) download the log (ZIP) with the button below, then 2) submit it in Moodle.',
    downloadButton: 'Download log',
    rescueButton: 'Rescue code (not a proof)',
    toggleProblem: 'Toggle Problem Panel',
    gate: {
      title: 'Start Exam',
      description:
        'Load the distributed problem package (.tcexam) and enter the proctor code announced by your invigilator.',
      descriptionWithoutCode: 'This exam does not need a proctor code. Press "Start" when you are ready.',
      fileStepTitle: 'Choose an Exam',
      fileStepDescription:
        'Choose the distributed problem package (.tcexam). If the exam needs a proctor code, you will enter it on the next screen.',
      packageLabel: 'Problem package (.tcexam)',
      dropHint: 'Choose a file or drop it here',
      codeLabel: 'Proctor code',
      startButton: 'Start',
      unlocking: 'Unlocking…',
      errorNoFile: 'Please select a problem package.',
      errorNoCode: 'Please enter the proctor code.',
      errorInvalidFile: 'Invalid package format (please select a .tcexam file).',
      errorNewerFormat:
        'This problem package uses a newer format than this editor supports. Please open the latest version of the editor.',
      errorUnsupportedFormat:
        'This problem package uses a format that is no longer supported. Please ask the exam administrator for a new one.',
      errorLegacyFormat:
        'This problem package uses the old format. Please ask the exam administrator to export it again from the authoring page.',
      errorUnusableId:
        'This problem package cannot be opened because of its exam ID or variant. Please ask the exam administrator for a new one.',
      errorMoveFailed:
        'The exam could not be opened because your browser could not save the problem package. Check the free storage space of your browser and choose the file again.',
      errorInvalidLink:
        'The exam could not be read from the link. Choose the distributed problem package (.tcexam), or open the link again.',
      errorUntrusted: 'This problem package could not be verified against a trusted exam authority signature.',
      errorWrongCode: 'Wrong proctor code. Please try again.',
      errorUnlockFailed: 'Unlock failed. Please check the package and the code.',
      attestationPending: 'Checking that you are human. You can start without waiting for it.',
      attestationVerified: 'Verified that you are human.',
      attestationFailed: 'Could not verify that you are human. You can still start.',
      environment: {
        sebOutside:
          'This exam is meant to be taken in Safe Exam Browser, but it is open in another browser. Reopen it with the .seb file from your proctor.',
        automationSigns:
          'This browser appears to be set up for automated control. If you don’t know why, close the browser and open it again.',
        notChecked: 'The state of this browser could not be checked. Please check again.',
        notCheckedAgain: 'The state of this browser still could not be checked. Start the exam and tell the proctor.',
        canStart: 'You can also start as is. If you are unsure, tell the proctor.',
        recheck: 'Check again',
        checking: 'Checking…',
        cleared: 'Checked again. Nothing to report.',
      },
    },
  },

  runArgs: {
    button: 'Args',
    buttonTitle: 'Set program arguments (argv)',
    unsupportedTitle: 'Program arguments are available for C / C++ only',
    dialogTitle: 'Program arguments',
    description:
      'Arguments passed to the program when this tab is run. Each field is one argument (from argv[1] on), passed as is, including spaces and quotes (no shell parsing). An empty field is an empty-string argument. Arguments are not recorded in the proof.',
    limits: 'Up to ${maxCount} arguments, ${maxLength} characters each.',
    empty: 'No arguments (argc = 1).',
    add: 'Add argument',
    remove: 'Remove argument ${index}',
    argLabel: 'Argument ${index}',
    errorTooMany: 'At most ${max} arguments are allowed. Not saved.',
    errorTooLong: 'Argument ${index} is too long (up to ${max} characters). Not saved.',
    errorNul: 'Argument ${index} cannot contain a NUL character. Not saved.',
    errorStorage: 'Could not write to the browser storage. The arguments were not saved.',
  },

  runFiles: {
    unsupported:
      'The language of the current tab does not use these files. Only C / C++ programs and p5.js sketches can read them.',
    inputsHeading: 'Input files',
    add: 'Add files',
    remove: 'Remove ${name} from the list',
    notAdded: 'Nothing was added.',
    outputsOwner: 'Generated by running ${name}',
    help: 'See how to read them and the limits',
    download: 'Download ${name}',
    notCollected: 'These could not be retrieved (this is separate from the exit code of the program).',
    notCarried: 'These are in the list, but are not passed to the next run.',
    storage:
      'Files are kept only in this page. They disappear when you reload, and are included in neither the proof nor the exported ZIP. Download the ones you need.',
    terminalFiles: 'Files written by the program: ${count}. Download them from the Explorer in the left bar.',
    terminalIssues: 'Files that could not be retrieved: ${count}. See the Explorer in the left bar for the reason.',
    inputIssues: {
      'empty-path': 'The name is empty.',
      'absolute-path': 'A name cannot start with /.',
      'empty-segment': 'A name cannot contain // or end with /.',
      'dot-segment': 'A name cannot be "." or "..".',
      backslash: 'A name cannot contain \\.',
      'invalid-character': 'The name contains characters that cannot be used, such as control characters.',
      'duplicate-path':
        'There is already a file with this name (upper and lower case are treated as the same). To replace it, remove it from the list first.',
      'path-conflict': 'There is a folder with the same name.',
      'reserved-name': 'This name is used by the runtime. Rename the file.',
      'output-conflict': 'output is the folder for generated files. Rename the file.',
      'too-many-files': 'At most ${maxInputs} input files are allowed.',
      'file-too-large': 'A file can be at most ${maxFile}.',
      'total-too-large': 'Input files can be at most ${maxTotal} in total.',
      'read-failed': 'The browser could not read the file.',
    },
    outputIssues: {
      'output-dir-unavailable': 'The output folder is missing (the program removed or replaced it).',
      unreadable: 'It could not be read (not a regular file, such as a symbolic link).',
      'unsafe-name': 'The name contains \\ or a control character.',
      'file-too-large': 'A file can be at most ${maxFile}.',
      'total-too-large': 'The generated files exceed ${maxTotal} in total.',
      'too-many-files': 'More than ${maxOutputs} files were generated. The rest were not retrieved.',
      'too-many-entries': 'There are more than ${maxEntries} files and folders. The rest were not retrieved.',
      'too-deep': 'The folder is nested more than ${maxDepth} levels deep, so its contents were not retrieved.',
    },
    materials: {
      inputsHeading: 'Distributed materials',
      readOnly: '${name} (distributed material, read-only)',
      notRead: 'The following materials could not be read.',
      storage:
        'The materials are stored in this browser and stay after a reload. Generated files are kept only on this page and disappear with the next run or a reload. Neither goes into the proof. Download what you need.',
      issues: {
        unreadable:
          'It cannot be read from this browser. Load the distributed problem file (.tcclass) again with "Load problem".',
        'sha256-mismatch':
          'It differs from the distributed one. Load the distributed problem file (.tcclass) again with "Load problem".',
      },
    },
  },

  programSources: {
    button: 'Sources',
    buttonTitle: 'Choose the files to compile together with this tab',
    unsupportedTitle: 'Files to compile together can be chosen for C tabs only',
    headerTitle:
      'Files to compile together cannot be chosen for a header (.h) tab. Running it runs this tab alone. Choose the files in a .c tab',
    dialogTitle: 'Files to compile together',
    entry: 'Tab to run: ${name}',
    description:
      'Choose the files to compile together when this tab is run. A .c file is compiled and linked with it, and a .h file is put next to it so that #include can read it. If you choose nothing, this tab is run on its own. The run is recorded only in the proof of this tab.',
    candidatesHeading: 'Other C tabs',
    noCandidates:
      'There are no other C tabs. Create a new tab, set its language to C and give it a name such as add.c or add.h, and it will be listed here.',
    errorTooMany: 'At most ${max} files can be compiled together. Not saved.',
    errorStorage: 'Could not write to the browser storage. The chosen files were not saved.',
    issues: {
      'invalid-name': 'Not run: "${name}" cannot be used as a file name. Rename the tab.',
      'entry-not-source':
        'Not run: "${name}" is not a .c file, so it cannot be run with the chosen files. Run the .c tab instead.',
      'bad-extension':
        'Not run: "${name}" is neither a .c nor a .h file, so it cannot be compiled together. Rename the tab.',
      'reserved-name': 'Not run: "${name}" is a name used by the runtime. Rename the tab.',
      'duplicate-path': 'Not run: another file has the same name as "${name}" (case is ignored). Rename the tab.',
      'input-conflict': 'Not run: "${name}" has the same name as an input file. Rename the tab or the input file.',
      'too-many-files':
        'Not run: at most ${max} files, including the tab you run, can be compiled together. Choose fewer files.',
    },
  },

  problemExamples: {
    heading: 'Examples to check your program',
    instructions:
      'Run your program (▶), type or paste an input into the terminal, and compare the output with the one shown here.',
    input: 'Input',
    output: 'Output',
    noInput: 'No input',
    copy: 'Copy input',
    copied: 'Copied',
  },

  class: {
    loader: {
      title: 'Load Problems',
      description:
        'Opens the distributed problem file (.tcclass) in a workspace of its own. Your current tabs are saved, and you can continue them when you return to this page.',
      packageLabel: 'Problem file (.tcclass)',
      dropHint: 'Choose a file or drop it here',
      loadButton: 'Load',
      skipButton: 'Skip',
      errorInvalidFile: 'The problem file is malformed (please select a .tcclass file).',
      errorNewerVersion:
        'This problem file was made for a newer version of TypedCode. Ask the person who distributed it which version to use.',
      errorInvalidMaterials:
        'The problem file was not loaded because its materials are invalid. Tell the person who distributed it.',
      materialIssues: {
        'empty-path': 'The name is empty.',
        'absolute-path': 'A name cannot start with /.',
        'empty-segment': 'A name cannot contain // or end with /.',
        'dot-segment': '. and .. cannot be used in a name.',
        backslash: 'A name cannot contain \\.',
        'invalid-character': 'The name contains a character that cannot be used, such as a control character.',
        'duplicate-path': 'The problem has another material with the same name (case is ignored).',
        'path-conflict': 'There is a folder with the same name.',
        'reserved-name': 'The name is used by the runtime.',
        'output-conflict': 'output is the folder for generated files and cannot be used.',
        'too-many-files': 'A problem can have at most ${maxFiles} materials.',
        'file-too-large': 'A material can be at most ${maxFile}.',
        'total-too-large': 'The materials of a problem can be at most ${maxTotal} in total.',
        'unknown-problem': 'The material belongs to a problem that is not in the file.',
        'path-not-normalized': 'The name is not written in NFC.',
        'materials-too-large': 'The materials exceed ${maxMaterials} in total.',
        'invalid-base64': 'The content is not valid Base64.',
        'sha256-mismatch': 'The content does not match its SHA-256 (it is corrupted).',
      },
    },
  },
};
