/**
 * README Template (English)
 * Template for the README.md file included in exported ZIP archives
 *
 * proof の仕様 (typing-proof@2 / typing-proof@1 / legacy 1.2.0) ごとに書き分ける (#937 / #1175)。値の材料は `readmeProofSpec.ts`
 */

import { README_MANIFEST_EXAMPLE } from './readmeManifestExample.js';
import {
  describedProofSpecs,
  formatIterations,
  formatPoswIterationsCell,
  formatProofFileLine,
  poswProofSpecs,
  README_POSW_ITERATIONS,
  type ReadmeProofSpec,
} from './readmeProofSpec.js';

export interface ReadmeTemplateParams {
  timestamp: string;
  totalFiles: number;
  totalScreenshots: number;
  sourceFiles: string[];
  proofFiles: string[];
  /** 同梱した問題文 (#778。授業・課題で問題を読み込んだタブだけ)。空・省略なら節を出さない */
  problemFiles?: string[];
  /** 同梱した教材の一覧と生成物 (#1258。授業・課題で教材のある問題のタブがあるときだけ)。空・省略なら節を出さない */
  attachmentFiles?: string[];
  /** 各 proof の仕様 (#937。`proofFiles` と同じ順)。省略なら typing-proof@1 と legacy を説明する */
  proofSpecs?: ReadmeProofSpec[];
}

export function generateReadmeEn(params: ReadmeTemplateParams): string {
  const { timestamp, totalFiles, totalScreenshots, sourceFiles, proofFiles } = params;

  const sourceFilesList = sourceFiles.map((f) => `- \`${f}\``).join('\n');
  const proofFilesList = proofFiles.map((f, i) => formatProofFileLine(f, params.proofSpecs?.[i])).join('\n');
  const problemSection = formatProblemSection(params.problemFiles ?? []);
  const attachmentSection = formatAttachmentSection(params.attachmentFiles ?? []);
  const specs = describedProofSpecs(params.proofSpecs);
  // PoSW を持つ仕様の proof が無い ZIP (typing-proof@2 だけ) では、PoSW の説明と反復数を出さない (#1175)
  const poswSpecs = poswProofSpecs(specs);
  const hasPosw = poswSpecs.length > 0;
  const plusPosw = (index: string): string => (hasPosw ? ` + PoSW[${index}]` : '');

  return `# TypedCode Proof Archive

## Overview

This archive contains typing proof data exported from TypedCode, a code editor that cryptographically records all editing operations into a tamper-evident hash chain (with server-signed time anchoring when available). See "What This Proves / Does NOT Prove" below for the precise guarantee.

**Generated:** ${timestamp}
**Total Source Files:** ${totalFiles}
**Total Screenshots:** ${totalScreenshots}

---

## Archive Contents

### Source Files
${sourceFilesList}

### Proof Files
${proofFilesList}
${problemSection}${attachmentSection}
### Screenshots
- \`screenshots/\` - Periodic screen captures
- \`screenshots/manifest.json\` - Screenshot metadata and hash mappings

---

## Hash Chain Architecture

TypedCode uses a cryptographic hash chain (similar to blockchain) to ensure the integrity of recorded events.

### How It Works

\`\`\`
Event[0] ─┐
          ├─► Hash[0] = SHA-256(Event[0]${plusPosw('0')})
          │
Event[1] ─┼─► Hash[1] = SHA-256(Event[1] + Hash[0]${plusPosw('1')})
          │
Event[2] ─┼─► Hash[2] = SHA-256(Event[2] + Hash[1]${plusPosw('2')})
          │
   ...    │
          │
Event[N] ─┴─► Hash[N] = SHA-256(Event[N] + Hash[N-1]${plusPosw('N')})
\`\`\`

Each event's hash depends on:
1. **Event Data** - The actual operation (keystroke, cursor move, etc.)
2. **Previous Hash** - The hash of the preceding event
${formatPoswDependency(specs)}
### Why Tampering Is Difficult

| Attack Scenario | Why It Fails |
|-----------------|--------------|
| Modify a single event | Changes that event's hash, invalidating all subsequent hashes |
| Insert/delete events | Breaks the chain continuity |
| Recompute entire chain | ${hasPosw ? "Requires redoing every event's PoSW in sequence. That alone does not prevent it, but with" : 'Nothing prevents the recomputation itself, but with'} signed checkpoints a rebuilt chain no longer matches the hashes the server signed |
| Forge timestamps | Checked against the order of adjacent events and the server time in signed checkpoints${hasPosw ? ' (PoSW is not evidence of time)' : ''} |

---

## Event Types

The following events are recorded in the hash chain:

### Editing Events
| Event Type | Description |
|------------|-------------|
| \`contentChange\` | Text insertion, deletion, or replacement |
| \`contentSnapshot\` | Periodic full content snapshot |
| \`cursorPositionChange\` | Cursor movement |
| \`selectionChange\` | Text selection changes |
| \`externalInput\` | Paste or drop operations (flagged) |

### Input Events
| Event Type | Description |
|------------|-------------|
| \`keyDown\` | Key press with timing data |
| \`keyUp\` | Key release with dwell time |

### Environment Events
| Event Type | Description |
|------------|-------------|
| \`visibilityChange\` | Tab visibility (active/inactive) |
| \`focusChange\` | Window focus state |
| \`windowResize\` | Browser window size changes |
| \`networkStatusChange\` | Online/offline status |

### Screen Capture Events
| Event Type | Description |
|------------|-------------|
| \`screenShareStart\` | Screen sharing initiated |
| \`screenShareStop\` | Screen sharing ended |
| \`screenshotCapture\` | Screenshot taken (hash recorded) |

### Authentication Events
| Event Type | Description |
|------------|-------------|
| \`humanAttestation\` | Cloudflare Turnstile verification |
| \`preExportAttestation\` | Pre-export verification |
| \`termsAccepted\` | Terms of service agreement |

### Language Events
| Event Type | Description |
|------------|-------------|
| \`languageSet\` | Language chosen or changed (${specs.includes('typing-proof@2') ? 'typing-proof@1 and typing-proof@2' : 'typing-proof@1'} proofs only; the verifier derives the language history from these) |

${specs.includes('typing-proof@2') ? typingProofV2EventsBlock() : ''}---

## Screenshot Verification

Screenshots are captured periodically and their hashes are recorded in the chain.

### Capture Triggers
- **Periodic**: Every 30 seconds
- **Leaving** (\`focusLost\`): Right after the window loses focus, and every 5 seconds while it stays unfocused. The first image may still show the screen before the switch
- **Returning** (\`focusRegained\`): When focus comes back to the editor. It shows the screen at the moment of return, not what was viewed while away
- **Manual**: User-triggered (future feature)

### Storage Format
- **Format**: JPEG (reduced quality, to keep the file small)
- **Location**: \`screenshots/\` folder in ZIP
- **Naming**: \`screenshot_000000_TIMESTAMP.jpg\`. TIMESTAMP is the capture time (UTC). The number is always 000000. If two captures have the same time, \`_2\`, \`_3\`, ... is added from the second one

### Manifest File (\`screenshots/manifest.json\`)

The manifest lists the screenshot files. \`imageHash\` links each of them to the events in the proof files:

\`\`\`json
${README_MANIFEST_EXAMPLE}
\`\`\`

\`eventSequence\` is always 0 and is not used. One image is recorded in the proof of every tab that was open, and each proof numbers its own events, so no single number can point to it.

### Verification Process

1. Read the manifest file
2. For each entry:
   - Locate the image file by \`filename\`
   - Compute SHA-256 hash of the image
   - Compare with \`imageHash\` in manifest
   - In the proof files, find the \`screenshotCapture\` event whose \`data.imageHash\` equals the entry's \`imageHash\`. At least one proof has it

---

## Proof File Structure

${formatProofStructureSection(specs)}
---

## Verification Steps

### Manual Verification

1. **Hash Chain Integrity**
   - Start from event #0
   - For each event, compute: \`SHA-256(event_data + previous_hash${hasPosw ? ' + posw' : ''})\`
   - Compare with stored \`hash\` value

2. **Screenshot Verification**
   - Compute SHA-256 of each image file
   - Match against \`imageHash\` in manifest
   - Match against \`data.imageHash\` in proof events

3. **Content Verification**
   - Replay all \`contentChange\` events
   - Compare final result with \`content\` field

### Automated Verification

Visit the TypedCode verification page and upload the proof JSON file for automated verification.

---

## Security Considerations

### What This Proves
- Tamper-evidence: changing any hashed value of a recorded event (its type, timestamp, input data or position) after export makes the SHA-256 hash chain${hasPosw ? ' / PoSW' : ''} verification fail (fields outside the hash, such as the display description, are not covered)
- The exported final code matches the recorded edit sequence (content replay)
- Time anchoring (only when signed checkpoints are present): the chain existed at the server-attested timestamps

### What This Does NOT Prove
- Identity of the person typing (the fingerprint identifies an environment, not a person)
- That a human — not a script — produced the events (synthetic or injected events validate the same way; behavioral signals are advisory only)
- That the code is original / not transcribed or retyped from elsewhere (real-time transcription is explicitly out of scope)
- That no external assistance was used

> Note: "pure typing" and the Turnstile attestation are advisory signals for the reviewer's judgment, not cryptographic guarantees (the attestation is not re-verified at proof-verification time). The cryptographic guarantee is tamper-evidence plus, when signed checkpoints exist, time-of-existence.

### Privacy Notes
- All data is stored locally in the browser
- Your code, keystrokes and personal information are never sent to the server
- The only things sent to the server are the Turnstile token for human verification and, for timestamping, the session ID, a hash of the device fingerprint, and hash-chain values with their timestamps
- Screenshots are only included in the exported ZIP
- Device fingerprint is hashed (not reversible)

---

## Technical Specifications

| Component | Specification |
|-----------|---------------|
| Hash Algorithm | SHA-256 |
${hasPosw ? `| PoSW Iterations | ${formatPoswIterationsCell(poswSpecs)} |\n` : ''}| Screenshot Format | JPEG (reduced quality) |
| Screenshot Interval | 30 seconds |
| Capture Interval While Unfocused | 5 seconds |
| Storage | IndexedDB (local) |

---

## License

This proof archive was generated by TypedCode.
For more information, visit: https://github.com/shinyaoguri/typedcode

---

*This README was automatically generated at export time.*
`;
}

/**
 * The problem statement section (#778). Says the files are not covered by the proof. Empty when there are none.
 */
function formatProblemSection(problemFiles: readonly string[]): string {
  if (problemFiles.length === 0) return '';
  const list = problemFiles.map((f) => `- \`${f}\``).join('\n');
  return `
### Problem Statements (not covered by the proof)
The statements of the problems loaded in class / assignment mode. They are copies of the statements in the distributed problem file, are not part of the hash chain or the proof files, and are not read by verification.
${list}
`;
}

/**
 * The section of the class attachments (#1258). Says they are self-reported, not covered by the proof, and compared with the
 * original class package by the grader. Empty when there are none.
 */
function formatAttachmentSection(attachmentFiles: readonly string[]): string {
  if (attachmentFiles.length === 0) return '';
  const list = attachmentFiles.map((f) => `- \`${f}\``).join('\n');
  return `
### Class Attachments (not covered by the proof)
\`attachments.json\` lists, for every tab of a problem with materials, the name, size and SHA-256 of each material it received and the outputs of its last run. \`outputs/<source name>/\` holds those outputs (up to 5 MiB in total; outputs that did not fit are only listed). Both are self-reported by the editor and are not part of the hash chain or the proof files. The grader compares them with the original class package (.tcclass), and the result does not change whether a proof passes. \`sourceSha256\` in the list tells whether the outputs came from a run of another version of the source than the submitted one.
${list}
`;
}

/** The PoSW item of "Each event's hash depends on" (#1175). Empty when no proof in the archive has PoSW */
function formatPoswDependency(specs: readonly ReadmeProofSpec[]): string {
  if (poswProofSpecs(specs).length === 0) return '';
  const exception = specs.includes('typing-proof@2') ? '; typing-proof@2 proofs have none' : '';
  return `3. **Proof of Sequential Work (PoSW)** - Sequential hash computation imposed on each event (not a proof of working time or keystroke timing${exception})\n`;
}

/**
 * The proof file structure section (#937). One example per proof format in the archive. The format is decided per
 * proof and identified by `kind` and `specVersion` (typing-proof@1 / @2) or `version` (legacy 1.2.0).
 */
function formatProofStructureSection(specs: readonly ReadmeProofSpec[]): string {
  return [formatProofStructureIntro(specs), ...specs.map(proofStructureBlock)].join('\n');
}

function formatProofStructureIntro(specs: readonly ReadmeProofSpec[]): string {
  if (specs.length === 1) return 'Each `*_proof.json` file contains:\n';
  if (specs.includes('typing-proof@2')) {
    return 'The format of each `*_proof.json` is decided per proof and is one of the following. typing-proof@1 and typing-proof@2 proofs have `kind: "typing-proof"` and a `specVersion`; a legacy 1.2.0 proof has `version: "1.2.0"`. The verifier tells them apart per proof.\n';
  }
  return 'The format of each `*_proof.json` is decided per proof and is one of the following. A typing-proof@1 proof has `kind: "typing-proof"`; a legacy 1.2.0 proof has `version: "1.2.0"`. The verifier tells them apart per proof.\n';
}

function proofStructureBlock(spec: ReadmeProofSpec): string {
  switch (spec) {
    case 'typing-proof@2':
      return typingProofV2Block();
    case 'typing-proof@1':
      return typingProofV1Block();
    case 'legacy':
      return legacyBlock();
  }
}

/** typing-proof@2 の proof にだけ記録するイベント (#1143) */
function typingProofV2EventsBlock(): string {
  return `### Events of typing-proof@2 proofs only
| Event Type | Description |
|------------|-------------|
| \`searchPerformed\` | Search in the code (search text and where it came from, search options) |
| \`replacePerformed\` | Replacement in the code (search text and replacement text, where each came from, number of matches) |
| \`screenshotFailed\` | A screenshot that could not be taken, with the reason |
| \`checkpointReceived\` | Receipt of a server signature (which checkpoint it signs, hash of the received signature) |
| \`sebAbsent\` | An exam meant for Safe Exam Browser was opened outside Safe Exam Browser (recorded each time it is opened) |

`;
}

function typingProofV2Block(): string {
  return `### typing-proof@2

Language choices and changes (\`languageSet\`) and the declared cause of each edit (\`edit\` of \`contentChange\`) are recorded in the hash chain, and the format identifiers (\`kind\`, \`specVersion\`) are bound into the first and the final hash.

\`\`\`json
{
  "kind": "typing-proof",
  "specVersion": 2,
  "mode": "casual",
  "language": "c",
  "typingProofHash": "final_proof_hash...",
  "typingProofData": {
    "initialEventChainHash": "chain_root...",
    "finalEventChainHash": "chain_hash...",
    "finalContentHash": "content_hash...",
    "fingerprintHash": "device_fingerprint...",
    "nonce": "random_nonce...",
    "metadata": { "totalEvents": 1234, "pasteEvents": 0, "dropEvents": 0, "...": "..." }
  },
  "proof": {
    "totalEvents": 1234,
    "finalHash": "last_event_hash...",
    "startTime": 1705312200000,
    "endTime": 1705315800000,
    "events": [
      {
        "sequence": 0,
        "type": "humanAttestation",
        "hash": "event_0_hash...",
        "previousHash": "chain_root...",
        "data": { ... }
      },
      { "sequence": 1, "type": "languageSet", "data": { "language": "c" }, ... },
      { "sequence": 2, "type": "contentChange", "edit": { "kind": "...", "group": 1, "replacementSource": null }, ... },
      ...
    ]
  },
  "fingerprint": { "hash": "device_hash...", "components": { ... } },
  "checkpoints": [ ... ],
  "filename": "example.c",
  "content": "// Source code..."
}
\`\`\`
`;
}

function typingProofV1Block(): string {
  return `### typing-proof@1

Language choices and changes (\`languageSet\`) are recorded in the hash chain, and the format identifiers (\`kind\`, \`specVersion\`) are bound into the first and the final hash. PoSW iterations: ${formatIterations('typing-proof@1')}.

\`\`\`json
{
  "kind": "typing-proof",
  "specVersion": 1,
  "mode": "casual",
  "language": "c",
  "typingProofHash": "final_proof_hash...",
  "typingProofData": {
    "initialEventChainHash": "chain_root...",
    "finalEventChainHash": "chain_hash...",
    "finalContentHash": "content_hash...",
    "fingerprintHash": "device_fingerprint...",
    "nonce": "random_nonce...",
    "metadata": { "totalEvents": 1234, "pasteEvents": 0, "dropEvents": 0, "...": "..." }
  },
  "proof": {
    "totalEvents": 1234,
    "finalHash": "last_event_hash...",
    "startTime": 1705312200000,
    "endTime": 1705315800000,
    "events": [
      {
        "sequence": 0,
        "type": "humanAttestation",
        "hash": "event_0_hash...",
        "previousHash": "chain_root...",
        "posw": { "iterations": ${README_POSW_ITERATIONS['typing-proof@1']}, "nonce": "...", "intermediateHash": "...", "computeTimeMs": 5 },
        "data": { ... }
      },
      { "sequence": 1, "type": "languageSet", "data": { "language": "c" }, ... },
      ...
    ]
  },
  "fingerprint": { "hash": "device_hash...", "components": { ... } },
  "checkpoints": [ ... ],
  "filename": "example.c",
  "content": "// Source code..."
}
\`\`\`
`;
}

function legacyBlock(): string {
  return `### legacy 1.2.0

The earlier format (proofs of tabs that started recording before the switch). PoSW iterations: ${formatIterations('legacy')}. Its \`language\` is a self-declared value that is neither hashed nor signed.

\`\`\`json
{
  "version": "1.2.0",
  "typingProofHash": "final_proof_hash...",
  "typingProofData": {
    "finalContentHash": "content_hash...",
    "finalEventChainHash": "chain_hash...",
    "deviceId": "device_fingerprint...",
    "metadata": { "totalEvents": 1234, "pasteEvents": 0, "dropEvents": 0, "...": "..." }
  },
  "proof": {
    "totalEvents": 1234,
    "finalHash": "last_event_hash...",
    "startTime": 1705312200000,
    "endTime": 1705315800000,
    "signature": "sha256_hash...",
    "events": [
      {
        "sequence": 0,
        "type": "humanAttestation",
        "hash": "event_0_hash...",
        "previousHash": "chain_root...",
        "posw": { "iterations": ${README_POSW_ITERATIONS.legacy}, "nonce": "...", "intermediateHash": "...", "computeTimeMs": 50 },
        "data": { ... }
      },
      ...
    ]
  },
  "fingerprint": { "hash": "device_hash...", "components": { ... } },
  "filename": "example.js",
  "content": "// Source code...",
  "language": "javascript"
}
\`\`\`
`;
}
