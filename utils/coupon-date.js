const DEFAULT_TZ = "Asia/Colombo";

const resolveTimeZone = (tz) => {
  if (!tz) return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TZ;
  }
};

// "YYYY-MM-DD" for "now" in the user's timezone
const getLocalDateString = (timeZone, now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: resolveTimeZone(timeZone),
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);

// "2026-12-03" -> "3 Dec 2026"
const formatDay = (day) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
  });

module.exports = { getLocalDateString, formatDay };