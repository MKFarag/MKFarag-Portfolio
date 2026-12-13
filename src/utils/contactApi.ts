import { CONFIG } from '../config';
import { CONTENT } from '../content';

export interface ContactMessagePayload {
  readonly name: string;
  readonly email: string;
  readonly need: string;
  readonly message: string;
}

export interface ContactSubmitResult {
  readonly status: number;
  readonly apiMessage: string;
}

export class ContactApiError extends Error {
  readonly code: 'MISSING_KEY' | 'NETWORK' | 'REJECTED';
  readonly status: number | null;

  constructor(
    message: string,
    code: 'MISSING_KEY' | 'NETWORK' | 'REJECTED',
    status: number | null = null,
  ) {
    super(message);
    this.name = 'ContactApiError';
    this.code = code;
    this.status = status;
  }
}

interface Web3FormsResponse {
  success?: unknown;
  message?: unknown;
}

/**
 * Isolated contact submission adapter (Web3Forms).
 * Swap provider logic here without modifying any UI module.
 */
export async function sendMessage(payload: ContactMessagePayload): Promise<void> {
  const rawKey = import.meta.env.VITE_WEB3FORMS_KEY;
  const accessKey = typeof rawKey === 'string' ? rawKey.trim() : '';

  if (accessKey.length === 0) {
    throw new ContactApiError('Contact form key is not configured.', 'MISSING_KEY');
  }

  const cf = CONFIG.contactForm;
  const name = payload.name.trim().slice(0, cf.nameMaxLength);
  const email = payload.email.trim().slice(0, cf.emailMaxLength);
  const need = payload.need.trim().slice(0, 80);
  const message = payload.message.trim().slice(0, cf.messageMaxLength);

  let response: Response;
  try {
    response = await fetch(cf.endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        access_key: accessKey,
        from_name: CONTENT.contactForm.fromName,
        replyto: email,
        name,
        email,
        message,
        subject: `Portfolio: ${need} — ${name}`,
        botcheck: '',
      }),
    });
  } catch {
    throw new ContactApiError('Network error while submitting contact form.', 'NETWORK');
  }

  let data: Web3FormsResponse | null = null;
  try {
    data = (await response.json()) as Web3FormsResponse;
  } catch {
    data = null;
  }

  const apiMessage =
    data && typeof data.message === 'string' && data.message.trim().length > 0
      ? data.message.trim()
      : `HTTP ${response.status}`;

  if (!response.ok || data?.success !== true) {
    throw new ContactApiError(apiMessage, 'REJECTED', response.status);
  }
}
