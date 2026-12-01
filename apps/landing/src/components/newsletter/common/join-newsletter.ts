'use server';

import { z } from 'zod';

import { handlePromise } from '@/lib/utils';

import { env } from '@/env';

const TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_ERROR_MESSAGE = 'Error verifying user, please refresh the page.';

const bodySchema = z.object({
  email: z.string().email(),
  turnstileToken: z.string()
});

export async function joinNewsletter(data: {
  email: string;
  turnstileToken: string;
}): Promise<{ message?: string; error?: string }> {
  const parsedBody = bodySchema.safeParse(data);
  if (!parsedBody.success) return { error: 'Email is not valid' };

  const { turnstileToken } = parsedBody.data;

  if (env.NEXT_PUBLIC_ENV === 'production') {
    const formData = new FormData();
    formData.append('secret', env.TURNSTILE_SECRET_KEY);
    formData.append('response', turnstileToken);

    const { res: turnstile, err: turnstileError } = await handlePromise(
      fetch(TURNSTILE_URL, { method: 'POST', body: formData })
    );

    if (turnstileError || !turnstile) return { error: TURNSTILE_ERROR_MESSAGE };

    const { res: turnstileData, err: turnstileDataError } = await handlePromise(turnstile.json());
    if (turnstileDataError || !turnstileData.success) return { error: TURNSTILE_ERROR_MESSAGE };
  }

  // TODO(newsletter): Connect the provider that replaces Beehiiv. The form is hidden until then
  // (NEWSLETTER_ENABLED), so nothing reaches this.
  return { error: 'Newsletter sign-up is unavailable right now' };
}
