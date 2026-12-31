import type { GetServerSideProps, PageConfig } from "next";
import { LoginPage } from "@/components/auth/login-page";
import { loginProps, type LoginProps } from "@/lib/auth/login-props";

/**
 * Sign in — a server-rendered HTML page with NO JavaScript at all (the
 * Pages Router's `unstable_runtimeJS: false`). Drawn by components/auth/login-page.tsx.
 * A student's first visit downloads no framework: the form is a plain POST
 * to /api/auth/login, which answers with a 303 to the role's home or back
 * here with ?error=<code>. Failure messages are server-rendered from the
 * code (lib/auth/sign-in-errors.ts), announced as an alert, tied to the
 * fields (aria-invalid + aria-describedby) and focus lands on the field to
 * fix — all without script. Measured: docs/CAPACITY.md, "Front-end budgets".
 */
export const config: PageConfig = { unstable_runtimeJS: false };

export const getServerSideProps: GetServerSideProps<LoginProps> = (context) => loginProps(context, "everyone");

export default LoginPage;
