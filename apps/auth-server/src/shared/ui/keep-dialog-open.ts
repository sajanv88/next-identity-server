/**
 * For a dialog's `onInteractOutside`: a click or focus outside doesn't close it, so what's typed,
 * or something shown only once (a secret, backup codes), isn't lost. Esc, the close button and
 * Cancel still close it.
 */
export function keepDialogOpen(event: Event): void {
  event.preventDefault();
}
