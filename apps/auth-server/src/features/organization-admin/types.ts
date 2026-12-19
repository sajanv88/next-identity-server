/** What the platform form shows after a save: a toast either way. */
export type PlatformState = {
  attempt: number;
  saved: boolean;
  /** How many of the platform's organizations moved to the client chosen. */
  moved: number;
  problem?: string;
};
