import {siteBrand} from './site-brand';
export interface EmailVerificationInput {
  to: string;
  code: string;
  apiKey: string;
  from: string;
}

export interface EmailVerificationResult { providerReference: string }

export async function sendEmailVerification(
  input: EmailVerificationInput,
  fetchImpl: typeof fetch = fetch,
): Promise<EmailVerificationResult> {
  if (!input.to || !/^\d{6}$/.test(input.code) || !input.apiKey || !input.from) {
    throw new Error('Verification delivery is not configured');
  }
  try {
    const result = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${input.apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': 'fox-cities-recovery/1.0',
      },
      body: JSON.stringify({
        from: input.from,
        to: input.to,
        subject: 'Verify your public business contact',
        text: `Your verification code is ${input.code}. This code verifies control of a public business contact. ${siteBrand.name} staff will never ask you for this code. The code expires in 10 minutes.`,
      }),
    });
    if (!result.ok) throw new Error('provider rejected request');
    const body = await result.json() as { id?: unknown };
    if (typeof body.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.id)) throw new Error('provider returned an invalid response');
    return { providerReference: body.id };
  } catch {
    throw new Error('Verification delivery unavailable');
  }
}
