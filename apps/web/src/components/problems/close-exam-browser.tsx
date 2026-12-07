"use client";

import { useEffect, useState } from "react";
import { LogOut } from "lucide-react";
import { finishExamBrowser, inExamBrowser } from "@/lib/exam/client/exam-browser-bridge";

/**
 * On a practice problem set to REC Exam Browser (December 2026): the way out
 * of the kiosk window once the student is done. Drawn only inside REC Exam
 * Browser. Quitting forgets the sitting's key; the window's session expires
 * on its own within four hours and is never renewed.
 */
export function CloseExamBrowserButton() {
  const [inside, setInside] = useState(false);
  useEffect(() => setInside(inExamBrowser()), []);
  if (!inside) return null;
  return (
    <button
      type="button"
      onClick={() => {
        if (window.confirm("Close REC Exam Browser? Anything you have not submitted stays as a draft.")) {
          finishExamBrowser();
        }
      }}
      className="inline-flex h-(--ws-ctl) items-center gap-1.5 rounded-lg border border-border px-2.5 text-sm font-medium text-text-secondary transition-colors hover:bg-primary-subtle hover:text-text"
    >
      <LogOut className="h-4 w-4" aria-hidden />
      Close exam browser
    </button>
  );
}
