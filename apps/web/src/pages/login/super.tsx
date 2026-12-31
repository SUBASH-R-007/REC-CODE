import type { GetServerSideProps, PageConfig } from "next";
import { LoginPage } from "@/components/auth/login-page";
import { loginProps, type LoginProps } from "@/lib/auth/login-props";

/**
 * /login/super: where super-admins sign in with a password while everybody
 * else signs in with Google (lib/auth/login-props.ts). Nothing links here.
 */
export const config: PageConfig = { unstable_runtimeJS: false };

export const getServerSideProps: GetServerSideProps<LoginProps> = (context) => loginProps(context, "super-admin");

export default LoginPage;
