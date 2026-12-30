// Route planning follows the local service calendar, not the UTC server date.
export function tripoliRouteDate(now = new Date(), offsetDays = 0): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? "";
  const date = get("year") + "-" + get("month") + "-" + get("day");
  return new Date(Date.parse(date + "T12:00:00Z") + offsetDays * 86400000).toISOString().slice(0, 10);
}
