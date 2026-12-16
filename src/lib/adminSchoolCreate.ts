/**
 * Client-side classification of the admin-user-management `create_school` response.
 *
 * Three outcomes, and only the server can make a failure "confirmed":
 * - created:     2xx with the committed school.
 * - not_saved:   the server positively reported that nothing was committed
 *                (validation, duplicate, auth refusal, or a rolled-back transaction). Safe to retry.
 * - unconfirmed: anything else (network error, timeout, lost/unreadable response, 5xx without a
 *                confirmed rollback, unexpected body). The school MAY exist; never say
 *                "Nothing was saved" here. The admin must refresh and check before retrying.
 */
export type CreatedSchool = { id: string; name: string; slug: string };

export type CreateSchoolOutcome =
  | { outcome: 'created'; school: CreatedSchool }
  | { outcome: 'not_saved'; message: string; code: string | null }
  | { outcome: 'unconfirmed'; message: string };

export const UNCONFIRMED_SCHOOL_MESSAGE =
  'We could not confirm whether the school was created. It may have been saved. ' +
  'Refresh the page and check Schools (and Recent admin audit) before trying again. Do not retry until you have checked.';

const ROLLED_BACK_MESSAGE =
  'School could not be created. Nothing was saved; you can try again or contact support.';

/** Codes the server only returns before writing anything (4xx). */
const NOT_SAVED_4XX_CODES = new Set([
  'INVALID_SCHOOL_NAME',
  'INVALID_SCHOOL_SLUG',
  'DUPLICATE_SCHOOL',
  'AUTH_REQUIRED',
  'AUTH_INVALID',
  'SUPERADMIN_REQUIRED',
]);

type InvokeResult = { data: unknown; error: unknown };
export type InvokeFn = (functionName: string, options: { body: Record<string, unknown> }) => Promise<InvokeResult>;

type ErrorPayload = { error?: unknown; code?: unknown; outcome?: unknown };

const isResponseLike = (value: unknown): value is Response =>
  typeof value === 'object' && value !== null &&
  typeof (value as Response).status === 'number' && typeof (value as Response).clone === 'function';

async function readPayload(response: Response): Promise<ErrorPayload | null> {
  try {
    const parsed = await response.clone().json();
    return parsed && typeof parsed === 'object' ? parsed as ErrorPayload : null;
  } catch {
    return null;
  }
}

const unconfirmed = (): CreateSchoolOutcome => ({ outcome: 'unconfirmed', message: UNCONFIRMED_SCHOOL_MESSAGE });

export async function classifyCreateSchoolResult(result: InvokeResult): Promise<CreateSchoolOutcome> {
  const { data, error } = result;
  if (!error) {
    const school = (data as { school?: Partial<CreatedSchool> } | null)?.school;
    if (school && typeof school.id === 'string' && school.id && typeof school.name === 'string') {
      return { outcome: 'created', school: { id: school.id, name: school.name, slug: String(school.slug ?? '') } };
    }
    // 2xx without a readable school: the server may well have committed it.
    return unconfirmed();
  }

  const context = (error as { context?: unknown }).context;
  if (!isResponseLike(context)) return unconfirmed(); // fetch rejected / timed out / relay lost

  const payload = await readPayload(context);
  if (!payload) return unconfirmed(); // unreadable body (gateway HTML, truncated response, ...)
  const code = typeof payload.code === 'string' ? payload.code : null;
  const message = typeof payload.error === 'string' && payload.error ? payload.error : null;
  const status = context.status;

  if (status >= 400 && status < 500 && code && NOT_SAVED_4XX_CODES.has(code)) {
    return { outcome: 'not_saved', message: message ?? ROLLED_BACK_MESSAGE, code };
  }
  if (payload.outcome === 'not_saved' && code === 'SCHOOL_CREATE_FAILED') {
    return { outcome: 'not_saved', message: message ?? ROLLED_BACK_MESSAGE, code };
  }
  return unconfirmed();
}

export async function createSchoolViaAdminFunction(invoke: InvokeFn, name: string): Promise<CreateSchoolOutcome> {
  let result: InvokeResult;
  try {
    result = await invoke('admin-user-management', { body: { action: 'create_school', name } });
  } catch {
    return unconfirmed();
  }
  return classifyCreateSchoolResult(result);
}
