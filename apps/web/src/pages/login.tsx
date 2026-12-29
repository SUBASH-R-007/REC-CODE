import type { GetServerSideProps, PageConfig } from "next";
import Head from "next/head";
import { CircleCheck, CodeXml, GraduationCap, LogIn } from "lucide-react";
import { Button, Field, Input } from "@recx/design";
import { GOOGLE_BUTTON_LABEL, GOOGLE_START_PATH, type SignInMethod } from "@recx/shared/google-sign-in";
import { OIDC_BUTTON_LABEL, OIDC_START_PATH } from "@recx/shared/oidc";
import { COLLEGE_NAME, PRODUCT_NAME, PRODUCT_TAGLINE } from "@/lib/brand/names";
import { LOGIN_IDENTIFIER_COOKIE } from "@/lib/auth/login-cookie";
import { RETURN_PARAM, safeReturnPath } from "@/lib/auth/return-path";
import { PASSWORD_SET_NOTICE } from "@/lib/auth/reset-errors";
import { signInErrorMessage } from "@/lib/auth/sign-in-errors";
import { SESSION_COOKIE } from "@/lib/auth/session-token";
import { hasLiveSession, offeredSignInMethod, offersLmsSignIn } from "@/lib/pages-server";
import { CollegeLogo } from "@/components/brand/college-logo";
import { Wordmark } from "@/components/shell/wordmark";

/**
 * Sign in — a server-rendered HTML page with NO JavaScript at all (the
 * Pages Router's `unstable_runtimeJS: false`; the only Pages Router page).
 * A student's first visit downloads no framework: the form is a plain POST
 * to /api/auth/login, which answers with a 303 to the role's home or back
 * here with ?error=<code>. Failure messages are server-rendered from the
 * code (lib/auth/sign-in-errors.ts), announced as an alert, tied to the
 * fields (aria-invalid + aria-describedby) and focus lands on the field to
 * fix — all without script. Measured: docs/CAPACITY.md, "Front-end budgets".
 */
export const config: PageConfig = { unstable_runtimeJS: false };

const HIGHLIGHTS = [
  "Original problems written for REC students",
  "Every submission judged in an isolated sandbox",
  "Per-test verdicts the moment judging finishes",
] as const;

const ERROR_ID = "login-error";

const SUBTITLES: Record<SignInMethod, string> = {
  PASSWORD: "Sign in with your roll number or college email.",
  BOTH: "Use your college Google account, or your roll number and password.",
  GOOGLE: "Sign in with your college Google account.",
};

type FieldName = "identifier" | "password";
type Props = {
  error: string | null;
  /** Draw the message above every way in, not inside the password form: it is not about that form. */
  atTop?: boolean;
  /** Shown after /reset-password set one (`?reset=1`): a success, not a failure. */
  notice: string | null;
  identifier: string;
  /** The fields the error is about (aria-invalid); credential errors name both — never which part was wrong. */
  invalid: FieldName[];
  /** Where focus starts after a failure: the field to fix. */
  focus: FieldName | null;
  /**
   * What the super-admin has left open (December 2026). With GOOGLE the
   * password form is only for super-admins and is folded away.
   */
  method: SignInMethod;
  /**
   * Is LMS sign-in configured (Phase 16i)? Drawn from `process.env` per
   * request, so switching it on is a restart rather than a release — and
   * so the button is never offered by a deployment whose routes would
   * answer `?error=lms-off`.
   */
  lms: boolean;
  /**
   * The readiness page to go back to after signing in, when the sign-in
   * page was reached from one (lib/auth/return-path.ts) -- Safe Exam
   * Browser opens a paper there with no cookies. Null otherwise.
   */
  returnTo?: string | null;
};

const OR = (
  <div className="my-6 flex items-center gap-3" aria-hidden>
    <span className="h-px flex-1 bg-border" />
    <span className="text-xs font-medium uppercase tracking-wide text-muted">or</span>
    <span className="h-px flex-1 bg-border" />
  </div>
);

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

function fieldsFor(code: string, identifier: string): Pick<Props, "invalid" | "focus"> {
  if (code.startsWith("identifier-")) return { invalid: ["identifier"], focus: "identifier" };
  // Google's refusals are about no field here, and nor is "passwords are off".
  if (code.startsWith("google-")) return { invalid: [], focus: null };
  if (code === "password-off") return { invalid: ["identifier", "password"], focus: "identifier" };
  if (code.startsWith("password-")) return { invalid: ["password"], focus: "password" };
  if (code === "credentials") return { invalid: ["identifier", "password"], focus: identifier ? "password" : "identifier" };
  return { invalid: [], focus: identifier ? "password" : "identifier" };
}

export const getServerSideProps: GetServerSideProps<Props> = async ({ req, res, query }) => {
  res.setHeader("Cache-Control", "private, no-store");

  // Already signed in: "/" sends each role to its home. A database outage
  // still shows the form (signing in then answers "unavailable" with a
  // reference) rather than an error page.
  const token = req.cookies[SESSION_COOKIE];
  const signedIn = await hasLiveSession(token).catch((error: unknown) => {
    console.error("[auth] session check failed on /login:", error instanceof Error ? error.message : error);
    return false;
  });
  const returnTo = safeReturnPath(first(query[RETURN_PARAM]));
  if (signedIn) return { redirect: { destination: returnTo ?? "/", permanent: false } };
  // Only when there is somewhere to go back to.
  const back = returnTo ? { returnTo } : {};

  // The identifier typed before a failed attempt: read once, then cleared
  // (with the attributes POST /api/auth/login set it with).
  const carried = req.cookies[LOGIN_IDENTIFIER_COOKIE];
  if (carried !== undefined) {
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader("Set-Cookie", `${LOGIN_IDENTIFIER_COOKIE}=; Path=/login; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
  }
  // A password was just set (POST /api/auth/reset-password lands here).
  const notice = first(query.reset) === "1" ? PASSWORD_SET_NOTICE : null;
  const code = first(query.error);
  const error = signInErrorMessage(code, first(query.retry), first(query.ref));
  const method = await offeredSignInMethod();
  // "Google only" closes the REC Learning door too.
  const lms = method !== "GOOGLE" && offersLmsSignIn();
  if (!error || !code) {
    return {
      props: { error: null, notice, identifier: "", invalid: [], focus: notice ? "identifier" : null, method, lms, ...back },
    };
  }
  const typed = (carried ?? "").slice(0, 254);
  const fields = fieldsFor(code, typed);
  // With "Google only", a message belongs to the folded form only when that
  // form was used: it names a field, or left its identifier behind.
  const atTop =
    code.startsWith("google-") || (method === "GOOGLE" && carried === undefined && fields.invalid.length === 0);
  if (atTop) fields.focus = null;
  return { props: { error, ...(atTop ? { atTop } : {}), notice, identifier: typed, ...fields, method, lms, ...back } };
};

export default function LoginPage({ error, atTop, notice, identifier, invalid, focus, method, lms, returnTo }: Props) {
  const google = method !== "PASSWORD";
  // Every field points at the message; the ones it is about are marked invalid.
  const describe = (field: FieldName) =>
    error && !atTop ? { "aria-describedby": ERROR_ID, ...(invalid.includes(field) ? { "aria-invalid": true } : {}) } : {};

  const alert = error ? (
    <p
      id={ERROR_ID}
      role="alert"
      className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger"
    >
      {error}
    </p>
  ) : null;
  const passwordForm = (
    <form method="post" action="/api/auth/login" className="mt-6 space-y-4">
      {returnTo ? <input type="hidden" name={RETURN_PARAM} value={returnTo} /> : null}
      <Field label="Roll number or college email" htmlFor="identifier">
        <Input
          id="identifier"
          name="identifier"
          defaultValue={identifier}
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          maxLength={254}
          placeholder="Roll number or you@rajalakshmi.edu.in"
          autoFocus={focus === "identifier"}
          {...describe("identifier")}
        />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          maxLength={1024}
          placeholder="Your password"
          autoFocus={focus === "password"}
          {...describe("password")}
        />
      </Field>

      {atTop ? null : alert}

      <Button type="submit" className="w-full" size="lg">
        <LogIn className="h-4 w-4" aria-hidden />
        Sign in
      </Button>
    </form>
  );

  return (
    <>
      <Head>
        <title>{`${error ? "Sign-in failed — " : ""}Sign in · ${PRODUCT_NAME}`}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {/*
          The App Router emits this link from app/icon.svg; a Pages Router
          page has to say it itself. Without it the browser falls back to
          requesting /favicon.ico, which does not exist — a 404 and a console
          error on the one page every student starts from. Found by
          Lighthouse's errors-in-console audit (Phase 10d).
        */}
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <meta
          name="description"
          content={`${PRODUCT_NAME} is the coding practice platform of ${COLLEGE_NAME}: original problems, instant judging and progress you can see.`}
        />
      </Head>
      <main id="main-content" tabIndex={-1} className="app-backdrop flex min-h-dvh outline-none">
        {/* Brand panel — decorative; hidden on small screens to keep the form first. */}
        <section
          aria-hidden
          className="relative hidden w-[44%] max-w-2xl flex-col justify-between overflow-hidden bg-linear-to-br from-primary-active via-primary-hover to-primary p-10 text-primary-fg lg:flex"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary-fg/15 ring-1 ring-primary-fg/25">
              <CodeXml className="h-6 w-6" />
            </span>
            <span className="font-display text-2xl font-bold tracking-tight">{PRODUCT_NAME}</span>
          </div>
          <div>
            <p className="max-w-md font-display text-4xl font-bold leading-tight tracking-tight">{PRODUCT_TAGLINE}</p>
            <ul className="mt-8 space-y-3">
              {HIGHLIGHTS.map((line) => (
                <li key={line} className="flex items-start gap-2.5 text-primary-fg/85">
                  <CircleCheck className="mt-0.5 h-5 w-5 shrink-0" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>
          {/* The college's own mark, where its name used to be set in
              small type (Phase 13b). The panel is `aria-hidden`, so the
              mark is decorative here -- the name is still announced from
              the footer under the form. */}
          <CollegeLogo size="lg" surface="brand" decorative />
        </section>

        {/* Form panel */}
        <section className="flex flex-1 items-center justify-center px-4 py-10">
          <div className="w-full max-w-md">
            {/* On a phone the brand panel is hidden, so this is the only
                place the institution appears above the fold (Phase 13b).
                The product's mark first, the college's under it: they say
                different things and neither substitutes for the other. */}
            <div className="mb-8 flex flex-col items-center gap-3 lg:hidden">
              <Wordmark size="lg" />
              <CollegeLogo size="sm" />
            </div>

            <div className="rounded-2xl border border-border bg-surface p-6 shadow-card sm:p-8">
              <h1 className="font-display text-2xl font-bold tracking-tight">Welcome back</h1>
              <p className="mt-1 text-sm text-text-secondary">{SUBTITLES[method]}</p>
              {notice && (
                <p
                  role="status"
                  className="mt-4 rounded-xl border border-success/25 bg-success-subtle px-3.5 py-2.5 text-sm text-success"
                >
                  {notice}
                </p>
              )}
              {atTop && alert ? <div className="mt-4">{alert}</div> : null}
              {google && (
                <a
                  href={returnTo ? `${GOOGLE_START_PATH}?${RETURN_PARAM}=${encodeURIComponent(returnTo)}` : GOOGLE_START_PATH}
                  rel="nofollow"
                  /* By hand for the reason given at the REC Learning link below. */
                  className="mt-6 inline-flex h-11 w-full items-center justify-center gap-3 rounded-xl border border-border-strong bg-surface px-5 text-base font-medium text-text transition-colors select-none hover:border-primary/40 hover:bg-primary-subtle"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- next/image needs script; this page has none */}
                  <img src="/brand/google-g.svg" alt="" width={18} height={18} />
                  {GOOGLE_BUTTON_LABEL}
                </a>
              )}
              {method === "GOOGLE" ? (
                /*
                 * A super-admin's password still works, as the way back in if
                 * Google breaks. Folded away with <details>, which needs no
                 * script, and open when the message is about this form.
                 */
                <details className="mt-6 border-t border-border pt-4" open={error !== null && !atTop}>
                  <summary className="cursor-pointer text-center text-xs text-muted">Super-admin sign-in</summary>
                  {passwordForm}
                </details>
              ) : (
                <>
                  {google && OR}
                  {passwordForm}
                </>
              )}
              {/*
                Phase 16i. SPEC §1 makes the LMS the identity source of
                record, and the roster import has created accounts with no
                password since Phase 4 — this is how those people get in.
                It is UNDER the password form, not above it: staff sign in
                with a password, the error messages above are about this
                form, and a student who does have a password should not
                have to read past a second option to use it.

                An anchor styled as a button rather than a <Button>: this
                page ships no JavaScript, /start is a GET, and a link is
                what a browser already knows how to do with one. The
                `rel="nofollow"` keeps a crawler from spending a state
                cookie nobody asked for.
              */}
              {lms && (
                <>
                  {OR}
                  <a
                    href={OIDC_START_PATH}
                    rel="nofollow"
                    /* The `outline` Button variant at size lg, by hand: @recx/design's
                       ButtonLink wraps next/link, and this page's whole point is that
                       no router ships. utilities.css gives every anchor the focus ring. */
                    className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-border-strong bg-surface px-5 text-base font-medium text-text transition-colors select-none hover:border-primary/40 hover:bg-primary-subtle"
                  >
                    <GraduationCap className="h-4 w-4" aria-hidden />
                    {OIDC_BUTTON_LABEL}
                  </a>
                  <p className="mt-2 text-center text-xs text-muted">
                    Students: use your course-pages account. No REC Code password needed.
                  </p>
                </>
              )}
              {method !== "GOOGLE" && (
                <>
                  {/*
                    A plain anchor, not next/link: this page ships no JavaScript
                    (unstable_runtimeJS: false) and a router that cannot run is
                    not worth the markup.
                  */}
                  {/*
                    2026-12-01. This was "Forgot your password?", an emailed
                    one-time link. This deployment sends no mail, so it is now a
                    change made with the current password; a forgotten one is
                    reset by the department (a temporary password).
                  */}
                  <p className="mt-6 text-center text-sm">
                    <a href="/change-password" className="font-medium text-primary underline-offset-2 hover:underline">
                      Change your password
                    </a>
                  </p>
                  <p className="mt-2 text-center text-xs text-muted">
                    Forgotten it? Ask your department coordinator to set a temporary password.
                  </p>
                  {/*
                    Phase 11f. A department may create accounts with a password it
                    hands out, and the holder is made to replace it before they
                    can reach anything — so the first sign-in needs one sentence
                    here rather than a support call.
                  */}
                  <p className="mt-2 text-center text-xs text-muted">
                    First time? Use the password your department gave you.
                  </p>
                </>
              )}
            </div>

            <p className="mt-6 text-center text-xs text-muted">
              {PRODUCT_NAME} · {COLLEGE_NAME}
            </p>
          </div>
        </section>
      </main>
    </>
  );
}
