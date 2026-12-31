/**
 * The .seb file a candidate opens to sit a kiosk paper (Phase 12y.8).
 *
 * Safe Exam Browser reads its settings from a `.seb` configuration: an
 * Apple property list naming the URL to open and how the browser should
 * behave while it is open. Until now this product verified SEB's headers
 * (Phase 6d) and left producing that file to the department — so a paper
 * set to KIOSK_SEB refused every candidate with *"open the exam from the
 * .seb file your department gave you"* and there was no such file.
 *
 * It is generated rather than uploaded because the one thing it must get
 * right is the start URL, and that is ours to know. A file hand-made in
 * the Config Tool and pointed at a mistyped host is a room of candidates
 * who cannot start.
 *
 * **What this file is not.** It is a configuration, not a lock. SEB's own
 * guarantees are what they are: on a machine where SEB is not installed
 * the link does nothing, a candidate can quit SEB, and nothing here
 * prevents a second device. `docs/PROCTORING.md` §2 says so plainly, and
 * the verification that makes the mode mean anything is the key check on
 * every request, not this file.
 *
 * **The Config Key.** SEB derives one from the settings and sends
 * `sha256(url + configKey)` on every request. It used to be left to an
 * administrator to read out of SEB Config Tool and save — and until they
 * did, every candidate already inside SEB was refused with a sentence
 * telling them to open SEB. Since this module writes every byte of the
 * file, it computes the key too (`sebConfigKey`), from the same settings
 * and by SEB's own rules (SafeExamBrowser.Configuration's DataProcessor,
 * Json and KeyGenerator, read 2026-12-01): only the keys in the file,
 * `originatorVersion` left out, keys in alphabetical order regardless of
 * case at every level, compact JSON with nothing escaped, SHA-256 as
 * lower-case hex. A key an administrator saves still wins, so a college
 * that hands out its own hand-made file can say so.
 */

export interface SebConfigOptions {
  /** Where SEB opens: the route that signs the student in and goes on to the page. */
  readonly startUrl: string;
  /** Where "quit" returns to, so a candidate who finishes can leave cleanly. */
  readonly quitUrl: string;
  /** The origin SEB is allowed to load at all; everything else is refused. */
  readonly allowedOrigin: string;
}

/**
 * XML text escaping.
 *
 * The values here are URLs, and a URL can carry an `&`. The first draft of
 * this module also took a `title` and never wrote it anywhere — a
 * parameter every caller filled in and nothing read, which the test for
 * escaping is what found. There is no SEB setting for a paper's name that
 * this file could honestly set, so there is no parameter for one either.
 */
function xml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** A scalar setting, typed the way SEB reads it. */
export type SebScalar = string | boolean | number;
/** One entry of an array setting, such as a URL filter rule. */
export type SebDict = Readonly<Record<string, SebScalar>>;
export type SebValue = SebScalar | readonly SebDict[];
export type SebSetting = readonly [key: string, value: SebValue];

const str = (key: string, value: string): SebSetting => [key, value];
const bool = (key: string, value: boolean): SebSetting => [key, value];
const int = (key: string, value: number): SebSetting => [key, Math.trunc(value)];

/**
 * The settings, in the order the file writes them. The file and the Config
 * Key are both made from this one list, so they cannot disagree.
 *
 * Every setting below is a decision, so every setting has a reason:
 */
export function sebConfigSettings(options: SebConfigOptions): readonly SebSetting[] {
  return [
    str("startURL", options.startUrl),
    // The one-time sign-in code rides on the `sebs://` link (`sebLaunchUrl`)
    // and SEB adds it to the start URL. It is not a setting, so the file, and
    // the Config Key with it, is the same for every student.
    bool("startURLAppendQueryParameter", true),
    // SEB sends the two headers this product verifies. Without this the
    // whole kiosk mode is decoration: the server would have nothing to
    // check and would refuse every request as `absent`. SEB for Windows
    // reads this one key for both the Config Key and the Browser Exam Key
    // header.
    bool("sendBrowserExamKey", true),
    bool("examSessionClearCookiesOnStart", true),
    // Quitting is allowed and goes somewhere sensible. A kiosk browser a
    // candidate cannot leave after handing in is a candidate sitting in
    // front of a locked screen asking for help.
    bool("allowQuit", true),
    str("quitURL", options.quitUrl),
    bool("quitURLConfirm", true),
    // One window, no second tab to wander into, no address bar to type
    // another site into. This is the part of kiosk mode that genuinely
    // helps: it removes the easy drift, not the determined cheat.
    int("browserViewMode", 1),
    bool("allowBrowsingBackForward", false),
    // INTEGER policies — 0 block, 1 open in the same window, 2 open a new
    // window — and SEB's default is 2. They were written as booleans, and
    // SEB for Windows maps this key with a switch on integer values, so
    // `false` matched nothing and every target="_blank" link opened a second
    // window: the opposite of the comment above. 1 keeps a link working
    // (it replaces the page) without a window to wander into, and
    // ...BlockForeign narrows it to this site. The script policy is the
    // macOS build's key; Windows reads only the link one.
    int("newBrowserWindowByLinkPolicy", 1),
    bool("newBrowserWindowByLinkBlockForeign", true),
    int("newBrowserWindowByScriptPolicy", 1),
    bool("enableBrowserWindowToolbar", false),
    bool("showMenuBar", false),
    bool("showTaskBar", true),
    bool("allowSpellCheck", false),
    bool("allowPreferencesWindow", false),
    // Reloading is allowed: a sitting is resumable by design, and a
    // candidate whose page breaks must be able to get it back.
    bool("browserWindowAllowReload", true),
    bool("showReloadButton", true),
    // Nothing but this college's own site loads at all.
    bool("URLFilterEnable", true),
    bool("URLFilterEnableContentFilter", true),
    // No files in or out. SEB for Windows reads two keys; allowDownUploads
    // is the macOS build's single one, and on its own it left Windows at
    // its defaults.
    bool("allowDownloads", false),
    bool("allowUploads", false),
    bool("allowDownUploads", false),
    // A virtual machine is the standard way to run a "kiosk" browser and a
    // second, unwatched desktop beside it.
    bool("allowVirtualMachine", false),
    bool("enableLogging", false),
    // Informational, and the one key SEB leaves out of the Config Key.
    str("originatorVersion", "REC Code"),
    ["URLFilterRules", [{ action: 1, active: true, expression: `${options.allowedOrigin}/*`, regex: false }]],
  ];
}

function plistScalar(value: SebScalar): string {
  if (typeof value === "string") return `<string>${xml(value)}</string>`;
  if (typeof value === "boolean") return `<${value ? "true" : "false"}/>`;
  return `<integer>${Math.trunc(value)}</integer>`;
}

/**
 * Build the configuration, as plain (unencrypted) XML.
 *
 * Unencrypted on purpose: an encrypted .seb hides its settings from the
 * candidate, and the settings here are not a secret — they are a start URL
 * and a short list of behaviours. What a password would protect is the
 * file against tampering, and the Config Key already does that: a file
 * edited by a candidate produces a different key and the server refuses
 * every request made with it.
 */
export function buildSebConfig(options: SebConfigOptions): string {
  const body: string[] = [];
  for (const [key, value] of sebConfigSettings(options)) {
    body.push(`  <key>${xml(key)}</key>`);
    if (!Array.isArray(value)) {
      body.push(`  ${plistScalar(value as SebScalar)}`);
      continue;
    }
    body.push("  <array>");
    for (const dict of value as readonly SebDict[]) {
      body.push("    <dict>");
      for (const [inner, scalar] of Object.entries(dict)) body.push(`      <key>${xml(inner)}</key>${plistScalar(scalar)}`);
      body.push("    </dict>");
    }
    body.push("  </array>");
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    ...body,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/**
 * SEB's ordering of keys: alphabetical, with case deciding only when it is
 * the sole difference (.NET's InvariantCulture comparer, which SEB uses —
 * for the plain ASCII letters every key here is made of, that is a
 * case-insensitive comparison with lower case first on a tie).
 */
export function sebKeyOrder(left: string, right: string): number {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  if (a !== b) return a < b ? -1 : 1;
  if (left === right) return 0;
  return left > right ? -1 : 1;
}

type SebJsonValue = SebScalar | readonly SebJsonValue[] | { readonly [key: string]: SebJsonValue };

/** SEB-JSON, byte for byte as SEB for Windows writes it before hashing. */
export function sebJson(value: SebJsonValue): string {
  if (typeof value === "string") return `"${value}"`;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(Math.trunc(value));
  if (Array.isArray(value)) return `[${(value as readonly SebJsonValue[]).map(sebJson).join(",")}]`;

  const dict = value as { readonly [key: string]: SebJsonValue };
  const ordered = Object.keys(dict).sort(sebKeyOrder);
  const last = ordered[ordered.length - 1];
  let out = "{";
  for (const key of ordered) {
    const inner = dict[key]!;
    const emptyDict = typeof inner === "object" && !Array.isArray(inner) && Object.keys(inner).length === 0;
    if (key.toLowerCase() === "originatorversion" || emptyDict) continue;
    out += `"${key}":${sebJson(inner)}`;
    // SEB decides the comma by the last key IN ORDER, not by the last one
    // it wrote. Reproduced rather than tidied: the hash is of its bytes.
    if (key !== last) out += ",";
  }
  return `${out}}`;
}

/** The JSON SEB hashes into the Config Key, for the file these options build. */
export function sebConfigKeyInput(options: SebConfigOptions): string {
  return sebJson(Object.fromEntries(sebConfigSettings(options)) as { [key: string]: SebJsonValue });
}

/**
 * The Config Key SEB computes for the file `buildSebConfig` writes.
 *
 * `sha256` (lower-case hex of the UTF-8 bytes) is injected, as it is for
 * `verifySeb`, so this module stays free of any one runtime's crypto.
 */
export function sebConfigKey(options: SebConfigOptions, sha256: (text: string) => string): string {
  return sha256(sebConfigKeyInput(options)).trim().toLowerCase();
}

/**
 * The options this deployment writes into the file for one paper, from the
 * origin the candidate reached it on. One function, used by the route that
 * serves the file and by the check that computes its key, so the two can
 * never be built from different URLs.
 */
export function sebConfigOptionsFor(origin: string, slug: string): SebConfigOptions {
  return {
    startUrl: `${origin}/api/exam/seb-start/${slug}`,
    quitUrl: `${origin}/assessments`,
    allowedOrigin: origin,
  };
}

/**
 * The options for one practice problem whose lockdown is SEB (December
 * 2026): the same file as a paper's, starting on the problem's own sign-in
 * route and quitting to the problem list. One function for the route that serves it
 * and the check that derives its Config Key, as for a paper.
 */
export function sebProblemConfigOptions(origin: string, slug: string): SebConfigOptions {
  return {
    startUrl: `${origin}/api/problems/seb-start/${slug}`,
    quitUrl: `${origin}/problems`,
    allowedOrigin: origin,
  };
}

/**
 * The link that hands the configuration straight to SEB.
 *
 * SEB registers the `seb:` and `sebs:` schemes: given `seb://host/path`, it
 * fetches that URL over http (and `sebs://` over https), reads the
 * configuration and opens the exam. That is what turns "download this
 * file, find it, open it with the right application" into one click — and
 * on a machine with no SEB the link simply does nothing, which is why the
 * page offers the plain download beside it.
 *
 * `code` is a one-time sign-in code. SEB for Windows takes everything from
 * the LAST `?` of the link's query, when there is a second one, and adds it to
 * the start URL (`ConfigurationOperation.HandleStartUrlQuery`). Written as
 * `&?launch=…`, it leaves the parameters before it readable by the route that
 * serves the file.
 */
export function sebLaunchUrl(configUrl: string, code?: string): string {
  const url = new URL(configUrl);
  const scheme = url.protocol === "https:" ? "sebs:" : "seb:";
  const query = url.search === "" ? "?" : url.search;
  const launch = code === undefined ? "" : `&?${SEB_LAUNCH_PARAM}=${encodeURIComponent(code)}`;
  return `${scheme}//${url.host}${url.pathname}${code === undefined ? url.search : query}${launch}`;
}

/** The start URL's parameter that carries the one-time sign-in code. */
export const SEB_LAUNCH_PARAM = "launch";
