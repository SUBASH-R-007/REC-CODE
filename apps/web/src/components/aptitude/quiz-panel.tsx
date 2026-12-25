"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Play } from "lucide-react";
import { Button, Field, Input } from "@recx/design";
import { startAptitudeQuiz } from "@/server/actions/aptitude-quiz";
import { QuizRunner, type RunnerProps } from "@/components/aptitude/quiz-runner";

/**
 * The quiz page's moving part: the start button (and the code, when the quiz
 * has one), then the running attempt. One component for both, because it is
 * what knows whether the attempt on screen was started just now.
 */
export function QuizPanel({
  quizId,
  canStart,
  startLabel,
  needsCode,
  running,
  children,
}: {
  quizId: string;
  canStart: boolean;
  startLabel: string;
  needsCode: boolean;
  running: Omit<RunnerProps, "justStarted"> | null;
  /** The page as it reads when no attempt is running. */
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const startedId = useRef<string | null>(null);

  if (running) return <QuizRunner key={running.attemptId} {...running} justStarted={startedId.current === running.attemptId} />;

  return (
    <div className="space-y-6">
      {children}
      {canStart ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            start(async () => {
              const result = await startAptitudeQuiz({ quizId, code: needsCode ? code : null });
              if (!result.ok) {
                setError(result.error);
                return;
              }
              startedId.current = result.data.attemptId;
              router.refresh();
            });
          }}
        >
          {needsCode ? (
            <Field label="Quiz code" htmlFor="quiz-code" hint="The staff member running the quiz gives you this." className="max-w-xs">
              <Input
                id="quiz-code"
                value={code}
                maxLength={12}
                autoComplete="off"
                autoCapitalize="characters"
                className="font-mono uppercase tracking-widest"
                onChange={(event) => setCode(event.target.value)}
              />
            </Field>
          ) : null}
          {error ? (
            <p role="alert" className="max-w-xl rounded-xl border border-danger/30 bg-danger-subtle p-3 text-sm text-danger">
              {error}
            </p>
          ) : null}
          <Button type="submit" size="lg" loading={pending} disabled={needsCode && code.trim() === ""}>
            <Play className="h-4 w-4" aria-hidden /> {startLabel}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

/** Reload the page's data once `at` passes: a quiz opening, or an attempt waiting to be marked. */
export function RefreshAt({ at, serverNow }: { at: string; serverNow: string }) {
  const router = useRouter();
  useEffect(() => {
    const wait = Math.max(1_000, Date.parse(at) - Date.parse(serverNow) + 1_000);
    // setTimeout holds at most about 24 days; a quiz further off can wait for a visit.
    if (wait > 86_400_000) return;
    const timer = setTimeout(() => router.refresh(), wait);
    return () => clearTimeout(timer);
  }, [at, router, serverNow]);
  return null;
}
