/**
 * The proctor code (trial-run fix, December 2026).
 *
 * An optional code an invigilator reads out in the room. When a paper has
 * one, a candidate types it on the readiness page before the sitting starts
 * or is resumed from another machine, so a paper cannot be begun by
 * somebody outside the room who only knows its link and a password.
 *
 * Six characters from an alphabet with no look-alikes -- no 0/O, no 1/I/L
 * -- because it is said aloud to a hall and typed by somebody nervous. The
 * database CHECK (`Assessment_proctor_code_check`) holds the same shape.
 */

export const PROCTOR_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const PROCTOR_CODE_LENGTH = 6;

const SHAPE = /^[A-HJ-KM-NP-Z2-9]{6}$/;

/**
 * What a candidate typed, as the code it is meant to be: upper case, with
 * spaces and dashes dropped (a code read out as "K7M X3P" is typed that
 * way). Anything else is left in, so it fails the comparison honestly.
 */
export function normaliseProctorCode(typed: string): string {
  return typed.replace(/[\s-]+/g, "").toUpperCase().slice(0, 32);
}

/** True for a code of the stored shape. */
export function isProctorCode(value: string): boolean {
  return SHAPE.test(value);
}

/**
 * A fresh code from `randomIndex(n)`, which must return a uniform integer in
 * [0, n) -- `crypto.randomInt` on the server. Injected so this module stays
 * free of Node and testable.
 */
export function makeProctorCode(randomIndex: (n: number) => number): string {
  let code = "";
  for (let i = 0; i < PROCTOR_CODE_LENGTH; i++) {
    code += PROCTOR_CODE_ALPHABET[randomIndex(PROCTOR_CODE_ALPHABET.length)]!;
  }
  return code;
}
