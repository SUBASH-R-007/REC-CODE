"use client";

import { useState } from "react";
import { RestrictedMode, type RestrictedModeProps } from "@/components/problems/restricted-mode";

/**
 * Aptitude content staff have put in restricted mode (December 2026). While
 * the cover is up the content underneath is inert, so it cannot be reached
 * from the keyboard either.
 */
export function RestrictedArea({
  active,
  children,
  ...mode
}: { readonly active: boolean; readonly children: React.ReactNode } & Omit<RestrictedModeProps, "onCover">) {
  const [covered, setCovered] = useState(active);
  return (
    <>
      <div inert={active && covered}>{children}</div>
      {active ? <RestrictedMode {...mode} onCover={setCovered} /> : null}
    </>
  );
}
