import { describe, expect, it } from 'vitest';
import { describeRuntimeError } from '../runtimeErrorMessage.js';

/** Chromium で実際に届いた形 (`command execution failed: RuntimeError: js: <文言>` の後にスタックトレース) */
const sdkError = (message: string, frame = 'main.wasm.__original_main', name = 'RuntimeError') =>
  `command execution failed: RuntimeError: js: ${message}\n${name}: ${message}\n    at ${frame} (wasm://wasm/main.wasm-00021b82:wasm-function[10]:0x2b2)`;

describe('describeRuntimeError (#1463)', () => {
  it.each([
    ['divide by zero', 'Division by zero'],
    ['remainder by zero', 'Division by zero'],
    ['Division by zero', 'Division by zero'],
    ['divide result unrepresentable', 'Integer overflow'],
    ['Integer overflow', 'Integer overflow'],
    ['Maximum call stack size exceeded', 'Stack overflow (recursion is too deep or never ends)'],
    ['unreachable', 'Program stopped abnormally (abort() was called or an assert() failed)'],
    [
      'Unreachable code should not be executed',
      'Program stopped abnormally (abort() was called or an assert() failed)',
    ],
  ])('describes "%s" as "%s"', (message, expected) => {
    expect(describeRuntimeError(sdkError(message))).toBe(expected);
  });

  it.each(['memory access out of bounds', 'Out of bounds memory access'])(
    'names the array index, the pointer and large local variables for "%s"',
    (message) => {
      expect(describeRuntimeError(sdkError(message))).toBe(
        'Memory access out of bounds (array index out of range, invalid pointer, or local variables larger than the 8 MiB stack)'
      );
    }
  );

  it('does not blame a null pointer for abort(), because reading NULL does not stop a wasm program', () => {
    expect(describeRuntimeError(sdkError('unreachable'))).not.toMatch(/null/i);
  });

  it('shows only the first line, without the stack trace, for an unknown error', () => {
    expect(describeRuntimeError(sdkError('something new'))).toBe('something new');
    expect(describeRuntimeError('something else\n    at somewhere')).toBe('something else');
  });

  it('is not misled by the names of the functions in the stack trace', () => {
    expect(describeRuntimeError(sdkError('divide by zero', 'main.wasm.unreachable'))).toBe('Division by zero');
    expect(describeRuntimeError(sdkError('something new', 'main.wasm.unreachable'))).toBe('something new');
  });
});
