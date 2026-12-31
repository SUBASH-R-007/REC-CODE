import Head from "next/head";
import { CircleCheck, CodeXml, GraduationCap, LogIn } from "lucide-react";
import { Button, Field, Input } from "@recx/design";
import { GOOGLE_BUTTON_LABEL, GOOGLE_START_PATH, type SignInMethod } from "@recx/shared/google-sign-in";
import { OIDC_BUTTON_LABEL, OIDC_START_PATH } from "@recx/shared/oidc";
import { COLLEGE_NAME, PRODUCT_NAME, PRODUCT_TAGLINE } from "@/lib/brand/names";
import { LOGIN_DOOR_FIELD, SUPER_ADMIN_DOOR } from "@/lib/auth/login-door";
import type { FieldName, LoginProps } from "@/lib/auth/login-props";
import { RETURN_PARAM } from "@/lib/auth/return-path";
import { CollegeLogo } from "@/components/brand/college-logo";
import { Wordmark } from "@/components/shell/wordmark";

/**
 * The sign-in page as drawn by /login and by /login/super (src/pages), which
 * draws it for super-admins while everybody else signs in with Google. It is
 * here, not in a page, because a page that imports another page moves both
 * into a shared chunk, and the build check could no longer see that /login
 * turns JavaScript off.
 */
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

const OR = (
  <div className="my-6 flex items-center gap-3" aria-hidden>
    <span className="h-px flex-1 bg-border" />
    <span className="text-xs font-medium uppercase tracking-wide text-muted">or</span>
    <span className="h-px flex-1 bg-border" />
  </div>
);

export function LoginPage(props: LoginProps) {
  const { error, atTop, notice, identifier, invalid, focus, method, lms, returnTo, inSeb, superAdmin } = props;
  const google = method !== "PASSWORD" && !inSeb && !superAdmin;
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
      {superAdmin ? <input type="hidden" name={LOGIN_DOOR_FIELD} value={SUPER_ADMIN_DOOR} /> : null}
      <Field label={superAdmin ? "College email or staff ID" : "Roll number or college email"} htmlFor="identifier">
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
          placeholder={superAdmin ? "you@rajalakshmi.edu.in" : "Roll number or you@rajalakshmi.edu.in"}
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
        {superAdmin ? <meta name="robots" content="noindex, nofollow" /> : null}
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
              <h1 className="font-display text-2xl font-bold tracking-tight">
                {superAdmin ? "Super-admin sign-in" : "Welcome back"}
              </h1>
              <p className="mt-1 text-sm text-text-secondary">{superAdmin ? "Sign in with your email and password." : SUBTITLES[inSeb && method === "BOTH" ? "PASSWORD" : method]}</p>
              {inSeb && method !== "PASSWORD" && !superAdmin && !error && (
                <p
                  role="status"
                  className="mt-4 rounded-xl border border-info/40 bg-info-subtle px-3.5 py-2.5 text-sm text-text"
                >
                  Google does not open in Safe Exam Browser. Quit it, sign in with Google in your usual browser, then
                  press “Open in Safe Exam Browser” on the exam or problem page: it signs you in by itself. If you have
                  already handed in, you can just quit.
                </p>
              )}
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
              {method !== "GOOGLE" || superAdmin ? (
                <>
                  {google && OR}
                  {passwordForm}
                </>
              ) : null}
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
              {lms && !inSeb && (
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
