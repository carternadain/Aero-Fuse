/** The time-of-day greeting, shared by sign-in and Home. */
export function greeting(h = new Date().getHours()): string {
  return h < 5 ? "Still up?" : h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
}
