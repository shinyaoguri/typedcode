/**
 * 新仕様 typing-proof@2 の式を固定ベクタで縛る (#1140、system-spec §4.12)。
 *
 * `fixtures/spec-vectors/typing-proof-2/` は一度だけ生成した値で、**作り直さない** (README.md)。
 * このテストが落ちたら、ベクタではなく `specs/typingProofV2/` の式が仕様からずれている。
 *
 * - 正のベクタは、実装の純関数と、実装を通さない計算 (`specV2Samples.ts` の `expectedHash`・`jcs` と WebCrypto) の
 *   両方で再計算して一致する
 * - 負のベクタは拒否されるか、正のベクタと一致しない。`@1` の固定ベクタも `@2` として読めない
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { deriveLanguageHistoryV1 } from '../specs/typingProofV1/languageHistory.js';
import { verifyEnvelope } from '../specs/typingProofV1/payloads.js';
import { importVerifyKeyV1 } from '../specs/typingProofV1/signatures.js';
import {
  ADDED_EVENT_TYPES_V2,
  EDIT_KINDS_V2,
  MAX_RECORDED_TEXT_LENGTH_V2,
  SPEC_V2_TAGS,
  computeCheckpointEnvelopeHashV2,
  computeCheckpointLinkHashV2,
  computeEventHashV2,
  computeFinalHashV2,
  computeRootV2,
  truncateRecordedTextV2,
  validateSebAttestationPayloadV1,
  validateSessionTokenPayloadV2,
  validateSignedCheckpointPayloadV2,
  verifySessionTokenV2,
  verifySignedCheckpointV2,
  type EditV2,
  type RecordedTextV2,
  type RootInputV2,
  type SignedCheckpointPayloadV2,
} from '../specs/typingProofV2/index.js';
import type { FinalHashInputV1 } from '../specs/typingProofV1/formulas.js';
import type { SignedEnvelopeV1 } from '../specs/typingProofV1/payloads.js';
import { expectedHash, jcs, rejectionOf, sha256Hex, withField, type Json } from './specV2Samples.js';

const VECTORS = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'spec-vectors');

function load<T>(name: string, spec = 'typing-proof-2'): T {
  return JSON.parse(readFileSync(join(VECTORS, spec, name), 'utf8')) as T;
}

interface EventRecord {
  event: Json & { type: string; edit?: EditV2 | null };
  hash: string;
}
interface Keyed {
  keyId: string;
  publicKeyJwk: JsonWebKey;
}
interface Envelope {
  payload: Json;
  signature: string;
  keyId: string;
  algorithm: string;
}
interface Rejection {
  name: string;
  code: string;
}

const rootVector = load<{ tag: string; cases: { name: string; input: RootInputV2; root: string }[] }>('root.json');
const eventVector = load<{
  tag: string;
  root: { input: RootInputV2; root: string };
  events: EventRecord[];
  languageHistory: unknown;
  omittedFields: EventRecord;
}>('event.json');
const finalVector = load<{ tag: string; content: string; input: FinalHashInputV1; finalHash: string }>('final.json');
const truncationVector = load<{
  limit: number;
  cases: { name: string; value: string; recorded: RecordedTextV2 }[];
}>('truncation.json');
const tokenVector = load<Keyed & { signingInput: string; envelope: Envelope }>('session-token.json');
const checkpointVector = load<
  Keyed & {
    linkTag: string;
    envelopeTag: string;
    checkpoints: {
      envelope: Envelope;
      signingInput: string;
      linkHash: string;
      envelopeHash: string;
      received: EventRecord;
    }[];
  }
>('signed-checkpoint.json');
const sebVector = load<Keyed & { attestations: (EventRecord & { signingInput: string })[] }>('seb-attestation.json');
const negativeVector = load<{
  sessionTokenPayloads: (Rejection & { payload: Json })[];
  signedCheckpointPayloads: (Rejection & { payload: Json })[];
  sebAttestationPayloads: (Rejection & { payload: Json })[];
  rootInputs: (Rejection & { input: RootInputV2 })[];
  events: (Rejection & { event: Json })[];
  tagRewrites: { of: 'root' | 'event' | 'final' | 'checkpointLink'; tag: string; body: Json; hash: string }[];
}>('negative.json');

const ALL_EVENTS: EventRecord[] = [
  ...eventVector.events,
  ...checkpointVector.checkpoints.map(({ received }) => received),
  ...sebVector.attestations,
];
const numbered = ALL_EVENTS.map((record, i) => {
  const kind = record.event.edit ? `/${record.event.edit.kind}` : '';
  return [i, `${record.event.type}${kind}`, record] as const;
});

const codeOf = (fn: () => unknown): string => {
  const result = rejectionOf(fn);
  return result === 'accepted' ? result : result.code;
};

/** 実装を通さずに署名を確かめる: `UTF-8(jcs(payload))` に対する ECDSA-P256 / SHA-256 */
async function verifiesIndependently({ publicKeyJwk }: Keyed, payload: unknown, signature: string): Promise<boolean> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const key = await crypto.subtle.importKey('jwk', publicKeyJwk, algorithm, false, ['verify']);
  const data = new TextEncoder().encode(jcs(payload));
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(signature, 'hex'), data);
}

describe('root.json', () => {
  it('records the root tag of the spec', () => {
    expect([rootVector.tag, SPEC_V2_TAGS.root]).toEqual(['typedcode:typing-proof@2:root', rootVector.tag]);
  });

  it('covers the none, session and exam anchors', () => {
    expect(rootVector.cases.map(({ input }) => input.anchor.type)).toEqual(['none', 'session', 'exam']);
  });

  it.each(rootVector.cases)('recomputes the root of "$name"', ({ input, root }) => {
    expect(computeRootV2(input)).toBe(root);
  });

  it.each(rootVector.cases)('agrees with an independent computation of "$name"', ({ input, root }) => {
    expect(expectedHash('typedcode:typing-proof@2:root', input)).toBe(root);
  });
});

describe('event.json and the events that carry a signature', () => {
  it('records the event tag of the spec', () => {
    expect([eventVector.tag, SPEC_V2_TAGS.event]).toEqual(['typedcode:typing-proof@2:event', eventVector.tag]);
  });

  it('covers exactly the edit kinds of the spec', () => {
    const kinds = new Set(ALL_EVENTS.flatMap(({ event }) => (event.edit ? [event.edit.kind] : [])));
    expect([...kinds].sort()).toEqual([...EDIT_KINDS_V2].sort());
  });

  it('covers every event type added by typing-proof@2 and environmentProbe', () => {
    const types = new Set(ALL_EVENTS.map(({ event }) => event.type));
    expect([...ADDED_EVENT_TYPES_V2, 'environmentProbe'].filter((type) => !types.has(type))).toEqual([]);
  });

  it('starts the chain at the recorded session root', () => {
    const { input, root } = eventVector.root;
    expect([computeRootV2(input), eventVector.events[0]!.event.previousHash]).toEqual([root, root]);
  });

  it('links each event to the hash of the previous one', () => {
    const { events } = eventVector;
    expect(events.slice(1).map(({ event }) => event.previousHash)).toEqual(events.slice(0, -1).map(({ hash }) => hash));
  });

  it.each(numbered)('recomputes the hash of event %i (%s)', (_i, _label, { event, hash }) => {
    expect(computeEventHashV2(event)).toBe(hash);
  });

  it.each(numbered)('agrees with an independent computation of event %i (%s)', (_i, _label, { event, hash }) => {
    expect(expectedHash('typedcode:typing-proof@2:event', event)).toBe(hash);
  });

  it('hashes omitted null fields (edit included) and ignored fields as recorded', () => {
    const { event, hash } = eventVector.omittedFields;
    expect(computeEventHashV2(event)).toBe(hash);
  });

  it('keeps the omitted-fields case equal to an event of the chain', () => {
    const { event, hash } = eventVector.omittedFields;
    expect(eventVector.events[event.sequence as number]!.hash).toBe(hash);
  });

  it('derives the recorded language history', () => {
    const history = deriveLanguageHistoryV1(eventVector.events.map(({ event }) => event as never));
    expect(history).toEqual(eventVector.languageHistory);
  });
});

describe('final.json', () => {
  it('records the final tag of the spec', () => {
    expect([finalVector.tag, SPEC_V2_TAGS.final]).toEqual(['typedcode:typing-proof@2:final', finalVector.tag]);
  });

  it('recomputes the final hash', () => {
    expect(computeFinalHashV2(finalVector.input)).toBe(finalVector.finalHash);
  });

  it('agrees with an independent computation', () => {
    expect(expectedHash('typedcode:typing-proof@2:final', finalVector.input)).toBe(finalVector.finalHash);
  });

  it('takes finalContentHash as the plain SHA-256 of the content', () => {
    expect(sha256Hex(finalVector.content)).toBe(finalVector.input.finalContentHash);
  });

  it('records the content that the edits of the chain produce', () => {
    const content = eventVector.events.reduce((text, { event }) => {
      if (event.type !== 'contentChange') return text;
      const offset = event.rangeOffset as number;
      return text.slice(0, offset) + String(event.data) + text.slice(offset + (event.rangeLength as number));
    }, '');
    expect(content).toBe(finalVector.content);
  });

  it('closes over the root and the last event of event.json', () => {
    const { initialEventChainHash, finalEventChainHash } = finalVector.input;
    expect([initialEventChainHash, finalEventChainHash]).toEqual([
      eventVector.root.root,
      eventVector.events.at(-1)!.hash,
    ]);
  });
});

describe('truncation.json', () => {
  it('records the limit of the spec', () => {
    expect([truncationVector.limit, MAX_RECORDED_TEXT_LENGTH_V2]).toEqual([1000, 1000]);
  });

  it.each(truncationVector.cases)('truncates "$name"', ({ value, recorded }) => {
    expect(truncateRecordedTextV2(value)).toEqual(recorded);
  });
});

describe('session-token.json', () => {
  const { envelope, signingInput } = tokenVector;

  it('verifies as session-token@2', async () => {
    const key = await importVerifyKeyV1(tokenVector.publicKeyJwk);
    expect(await verifySessionTokenV2(envelope, key)).toEqual({ valid: true, payload: envelope.payload });
  });

  it('carries a signature over the canonical payload', async () => {
    expect(await verifiesIndependently(tokenVector, envelope.payload, envelope.signature)).toBe(true);
  });

  it('records the canonical payload as the signing input', () => {
    expect(jcs(envelope.payload)).toBe(signingInput);
  });

  it('names its signing key', () => {
    expect(envelope.keyId).toBe(tokenVector.keyId);
  });
});

describe('signed-checkpoint.json', () => {
  const cases = checkpointVector.checkpoints.map((checkpoint, i) => [i, checkpoint] as const);

  it('records the link and envelope tags of the spec', () => {
    expect([checkpointVector.linkTag, checkpointVector.envelopeTag]).toEqual([
      'typedcode:signed-checkpoint@2:link',
      'typedcode:signed-checkpoint@2:envelope',
    ]);
  });

  it.each(cases)('verifies checkpoint %i as signed-checkpoint@2', async (_i, { envelope }) => {
    const key = await importVerifyKeyV1(checkpointVector.publicKeyJwk);
    expect(await verifySignedCheckpointV2(envelope, key)).toEqual({ valid: true, payload: envelope.payload });
  });

  it.each(cases)('carries a signature over the canonical payload of checkpoint %i', async (_i, { envelope }) => {
    expect(await verifiesIndependently(checkpointVector, envelope.payload, envelope.signature)).toBe(true);
  });

  it.each(cases)('records the canonical payload of checkpoint %i', (_i, { envelope, signingInput }) => {
    expect(jcs(envelope.payload)).toBe(signingInput);
  });

  it.each(cases)('names the signing key of checkpoint %i', (_i, { envelope }) => {
    expect(envelope.keyId).toBe(checkpointVector.keyId);
  });

  it.each(cases)('recomputes the link hash of checkpoint %i', (_i, { envelope, linkHash }) => {
    const payload = envelope.payload as unknown as SignedCheckpointPayloadV2;
    expect(computeCheckpointLinkHashV2(payload)).toBe(linkHash);
  });

  it.each(cases)('agrees with an independent link hash of checkpoint %i', (_i, { envelope, linkHash }) => {
    expect(expectedHash('typedcode:signed-checkpoint@2:link', envelope.payload)).toBe(linkHash);
  });

  it.each(cases)('recomputes the envelope hash of checkpoint %i', (_i, { envelope, envelopeHash }) => {
    const signed = envelope as unknown as SignedEnvelopeV1<SignedCheckpointPayloadV2>;
    expect(computeCheckpointEnvelopeHashV2(signed)).toBe(envelopeHash);
  });

  it.each(cases)('agrees with an independent envelope hash of checkpoint %i', (_i, { envelope, envelopeHash }) => {
    expect(expectedHash('typedcode:signed-checkpoint@2:envelope', envelope)).toBe(envelopeHash);
  });

  it.each(cases)(
    'receives checkpoint %i by its index and envelope hash',
    (_i, { envelope, envelopeHash, received }) => {
      expect(received.event.data).toEqual({ checkpointIndex: envelope.payload.checkpointIndex, envelopeHash });
    }
  );

  it('links each checkpoint to the previous one', () => {
    const { checkpoints } = checkpointVector;
    expect(checkpoints.map(({ envelope }) => envelope.payload.previousSignedCheckpointHash)).toEqual([
      null,
      checkpoints[0]!.linkHash,
    ]);
  });

  it.each(cases)('points checkpoint %i at an event of event.json', (_i, { envelope }) => {
    const { eventIndex, chainHash, contentHash, initialEventChainHash } = envelope.payload;
    const { event, hash } = eventVector.events[eventIndex as number]!;
    expect({ chainHash, contentHash, initialEventChainHash }).toEqual({
      chainHash: hash,
      contentHash: sha256Hex(jcs(event.data)),
      initialEventChainHash: eventVector.root.root,
    });
  });
});

describe('seb-attestation.json', () => {
  const cases = sebVector.attestations.map((record, i) => [i, record.event.data as Envelope, record] as const);

  it.each(cases)('verifies attestation %i as seb-attestation@1', async (_i, envelope) => {
    const key = await importVerifyKeyV1(sebVector.publicKeyJwk);
    expect(await verifyEnvelope<unknown>(envelope, validateSebAttestationPayloadV1, key)).toEqual({
      valid: true,
      payload: envelope.payload,
    });
  });

  it.each(cases)('carries a signature over the canonical payload of attestation %i', async (_i, envelope) => {
    expect(await verifiesIndependently(sebVector, envelope.payload, envelope.signature)).toBe(true);
  });

  it.each(cases)('records the canonical payload of attestation %i', (_i, envelope, { signingInput }) => {
    expect(jcs(envelope.payload)).toBe(signingInput);
  });

  it.each(cases)('names the signing key of attestation %i', (_i, envelope) => {
    expect(envelope.keyId).toBe(sebVector.keyId);
  });

  it('binds the attestations to an event hash and to the root of event.json', () => {
    expect(cases.map(([, envelope]) => envelope.payload.chainHash)).toEqual([
      eventVector.events[1]!.hash,
      eventVector.root.root,
    ]);
  });
});

describe('negative.json', () => {
  it.each(negativeVector.sessionTokenPayloads)('rejects the session-token@2 payload: $name', ({ payload, code }) => {
    expect(codeOf(() => validateSessionTokenPayloadV2(payload))).toBe(code);
  });

  it.each(negativeVector.signedCheckpointPayloads)(
    'rejects the signed-checkpoint@2 payload: $name',
    ({ payload, code }) => {
      expect(codeOf(() => validateSignedCheckpointPayloadV2(payload))).toBe(code);
    }
  );

  it.each(negativeVector.sebAttestationPayloads)(
    'rejects the seb-attestation@1 payload: $name',
    ({ payload, code }) => {
      expect(codeOf(() => validateSebAttestationPayloadV1(payload))).toBe(code);
    }
  );

  it.each(negativeVector.rootInputs)('rejects the root input: $name', ({ input, code }) => {
    expect(codeOf(() => computeRootV2(input))).toBe(code);
  });

  it.each(negativeVector.events)('rejects the event: $name', ({ event, code }) => {
    expect(codeOf(() => computeEventHashV2(event))).toBe(code);
  });

  it.each(negativeVector.tagRewrites)('records the hash of the $of body under $tag', ({ tag, body, hash }) => {
    expect(expectedHash(tag, body)).toBe(hash);
  });

  it.each(negativeVector.tagRewrites)('does not accept $tag for the $of hash', ({ of, body, hash }) => {
    const recompute = {
      root: () => computeRootV2(body as unknown as RootInputV2),
      event: () => computeEventHashV2(body),
      final: () => computeFinalHashV2(body as unknown as FinalHashInputV1),
      checkpointLink: () => computeCheckpointLinkHashV2(body as unknown as SignedCheckpointPayloadV2),
    };
    expect(recompute[of]()).not.toBe(hash);
  });
});

describe('the frozen typing-proof@1 vectors read as typing-proof@2', () => {
  const token = load<Keyed & { envelope: Envelope }>('session-token.json', 'typing-proof-1');
  const checkpoints = load<Keyed & { checkpoints: { envelope: Envelope }[] }>(
    'signed-checkpoint.json',
    'typing-proof-1'
  );

  it('rejects the signed session-token@1', async () => {
    const key = await importVerifyKeyV1(token.publicKeyJwk);
    expect(await verifySessionTokenV2(token.envelope, key)).toEqual({ valid: false, code: 'spec-version-mismatch' });
  });

  it('rejects the signed session-token@1 after only its specVersion is rewritten', async () => {
    const key = await importVerifyKeyV1(token.publicKeyJwk);
    const renamed = withField(token.envelope, 'payload.specVersion', 2);
    expect(await verifySessionTokenV2(renamed, key)).toEqual({ valid: false, code: 'proof-spec-mismatch' });
  });

  it('rejects the signed signed-checkpoint@1', async () => {
    const key = await importVerifyKeyV1(checkpoints.publicKeyJwk);
    const { envelope } = checkpoints.checkpoints[0]!;
    expect(await verifySignedCheckpointV2(envelope, key)).toEqual({ valid: false, code: 'spec-version-mismatch' });
  });

  it('reproduces the @2 root that the @1 negative vector recorded for the rewritten tag', () => {
    const { rootTagRewrites } = load<{ rootTagRewrites: { tag: string; input: RootInputV2; hash: string }[] }>(
      'negative.json',
      'typing-proof-1'
    );
    const rewritten = rootTagRewrites.find(({ tag }) => tag === 'typedcode:typing-proof@2:root')!;
    expect(computeRootV2(rewritten.input)).toBe(rewritten.hash);
  });
});
