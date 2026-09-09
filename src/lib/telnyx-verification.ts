interface TelnyxInput {
  phoneNumber: string;
  apiKey: string;
  verifyProfileId: string;
}

export type StartSmsVerificationInput = TelnyxInput;
export interface CheckSmsVerificationInput extends TelnyxInput { code: string }
export type SmsVerificationStatus = 'accepted' | 'rejected' | 'expired' | 'attempts_exceeded' | 'failed';

const headers = (apiKey: string) => ({
  Authorization: `Bearer ${apiKey}`,
  'Content-Type': 'application/json',
  Accept: 'application/json',
  'User-Agent': 'fox-cities-recovery/1.0',
});

function configured(input: TelnyxInput) {
  return /^\+[1-9]\d{7,14}$/.test(input.phoneNumber) && Boolean(input.apiKey) && Boolean(input.verifyProfileId);
}

export async function startSmsVerification(
  input: StartSmsVerificationInput,
  fetchImpl: typeof fetch = fetch,
): Promise<{ providerReference: string }> {
  if (!configured(input)) throw new Error('Verification delivery is not configured');
  try {
    const result = await fetchImpl('https://api.telnyx.com/v2/verifications/sms', {
      method: 'POST', headers: headers(input.apiKey), signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ phone_number: input.phoneNumber, verify_profile_id: input.verifyProfileId }),
    });
    if (!result.ok) throw new Error('provider rejected request');
    const body = await result.json() as { data?: { id?: unknown; status?: unknown } };
    if (typeof body.data?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.data.id) || body.data.status !== 'pending') {
      throw new Error('provider returned an invalid response');
    }
    return { providerReference: body.data.id };
  } catch {
    throw new Error('Verification delivery unavailable');
  }
}

export async function checkSmsVerification(
  input: CheckSmsVerificationInput,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: SmsVerificationStatus }> {
  if (!configured(input) || !/^\d{4,10}$/.test(input.code)) return { status: 'rejected' };
  try {
    const result = await fetchImpl(
      `https://api.telnyx.com/v2/verifications/by_phone_number/${encodeURIComponent(input.phoneNumber)}/actions/verify`,
      {
        method: 'POST', headers: headers(input.apiKey), signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ code: input.code, verify_profile_id: input.verifyProfileId }),
      },
    );
    if (!result.ok) return { status: 'failed' };
    const body = await result.json() as { data?: { response_code?: unknown } };
    switch (body.data?.response_code) {
      case 'accepted': return { status: 'accepted' };
      case 'rejected': return { status: 'rejected' };
      case 'expired': return { status: 'expired' };
      case 'max_attempts_exceeded': return { status: 'attempts_exceeded' };
      default: return { status: 'failed' };
    }
  } catch {
    return { status: 'failed' };
  }
}
