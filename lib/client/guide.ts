// Small helpers the forms use. Everything here is pure or takes its browser pieces as arguments, so the tests can run it.

export interface CopyResult {
  ok: boolean;
  message: string;
}

export const COPY_OK = 'Copied to the clipboard.';
export const COPY_BLOCKED = 'Copy failed. The browser blocked the clipboard. Select the text and copy it by hand.';
export const COPY_UNAVAILABLE = 'Copying is not available in this browser or on this address. Select the text and copy it by hand.';

// `write` is the clipboard writer, or undefined when the browser has none, as on a page that is not served over https.
export async function copyText(write: ((text: string) => Promise<void>) | undefined, value: string): Promise<CopyResult> {
  if (!write) return { ok: false, message: COPY_UNAVAILABLE };
  try {
    await write(value);
    return { ok: true, message: COPY_OK };
  } catch {
    return { ok: false, message: COPY_BLOCKED };
  }
}

// Runs one task at a time. A call made while one is running does not start another and reports ran: false.
export function exclusive(): <T>(task: () => Promise<T>) => Promise<{ ran: true; value: T } | { ran: false }> {
  let busy = false;
  return async <T>(task: () => Promise<T>) => {
    if (busy) return { ran: false } as const;
    busy = true;
    try {
      return { ran: true, value: await task() } as const;
    } finally {
      busy = false;
    }
  };
}

// Moves keyboard focus to the first field the last validation marked invalid. Runs after the render that shows the errors.
export function focusFirstInvalid(form: HTMLFormElement | null): void {
  if (!form) return;
  setTimeout(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
}
