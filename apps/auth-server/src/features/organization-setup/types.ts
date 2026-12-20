/** What a setup form shows after an attempt: its problems, or a notice. */
export type SetupFormState = {
  attempt: number;
  done?: boolean;
  /** Where the browser goes now: the IdP, for a test sign-in. */
  leavingFor?: string;
  notice?: string;
  formError?: string;
  errors?: Partial<Record<string, string>>;
};
