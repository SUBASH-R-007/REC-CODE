import { describe, expect, it } from "vitest";
import {
  PROCTOR_CODE_ALPHABET,
  isProctorCode,
  makeProctorCode,
  normaliseProctorCode,
} from "../src/proctor-code";

describe("the proctor code", () => {
  it("has no characters that are read or typed as each other", () => {
    for (const ambiguous of ["0", "O", "1", "I", "L"]) expect(PROCTOR_CODE_ALPHABET).not.toContain(ambiguous);
  });

  it("makes six characters from its alphabet, and every one is a valid code", () => {
    let n = 0;
    const code = makeProctorCode((size) => n++ % size);
    expect(code).toHaveLength(6);
    expect(isProctorCode(code)).toBe(true);
    for (let i = 0; i < 50; i++) {
      expect(isProctorCode(makeProctorCode((size) => Math.floor(Math.random() * size)))).toBe(true);
    }
  });

  it("accepts the code however a candidate spaces or cases it", () => {
    expect(normaliseProctorCode(" k7m x3p ")).toBe("K7MX3P");
    expect(normaliseProctorCode("K7M-X3P")).toBe("K7MX3P");
  });

  it("refuses anything that is not the stored shape", () => {
    for (const value of ["", "K7MX3", "K7MX3PP", "K7MX3O", "k7mx3p", "K7MX1P"]) expect(isProctorCode(value)).toBe(false);
  });
});
