/** A quiz's times as students read them: campus time, always. */
const WHEN = new Intl.DateTimeFormat("en-IN", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});

export const quizTime = (d: Date) => `${WHEN.format(d)} IST`;
