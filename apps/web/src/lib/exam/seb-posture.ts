/**
 * Which halls of a KIOSK_SEB paper accept a request that never came from
 * Safe Exam Browser.
 *
 * SEB sends two hashes. The Config Key hash proves the right .seb file is in
 * use, and nothing more: with no key saved, the accepted Config Key is
 * derived from the paper's origin and slug (lib/exam/containment.ts,
 * `sebKeySetsFor`), which every candidate knows, and a saved one can be read
 * out of the unencrypted file candidates are given. Only the Browser Exam
 * Key binds a request to the SEB binary. A hall that resolves to no Browser
 * Exam Key therefore accepts an ordinary browser that adds the computed
 * header, and the paper's admin page says so (docs/PROCTORING.md).
 *
 * Mirrors `sebKeysFor`'s precedence: a hall's own pair when it has either
 * key, else the college-wide pair. Pure, for the page and its test.
 */

export interface SebKeyFlags {
  readonly configKey: boolean;
  readonly browserExamKey: boolean;
}

export function hallsWithoutBrowserExamKey(
  halls: readonly { readonly label: string; readonly sebKeys: SebKeyFlags }[],
  college: SebKeyFlags,
): string[] {
  return halls
    .filter((hall) => {
      const own = hall.sebKeys.configKey || hall.sebKeys.browserExamKey;
      return !(own ? hall.sebKeys.browserExamKey : college.browserExamKey);
    })
    .map((hall) => hall.label);
}
