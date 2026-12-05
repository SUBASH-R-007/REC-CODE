import { redirect } from "next/navigation";
import { requireSuperAdminPage } from "@/lib/auth/guards";

/**
 * `/super/inactivity`: the address people reach for, sent to where the
 * inactivity rules actually live. Guarded like every /super page, so the
 * redirect itself tells a non-super-admin nothing.
 */
export default async function SuperInactivityShortcut() {
  await requireSuperAdminPage();
  redirect("/super/settings/inactivity");
}
