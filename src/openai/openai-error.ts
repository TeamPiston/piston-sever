import { APIError } from 'openai';

/** OpenAI 오류를 사용자에게 보여줄 문구와 다시 시도해도 되는지로 바꾼다. OpenAI 오류가 아니면 null. */
export function describeOpenAiError(
  error: unknown,
): { message: string; retryable: boolean } | null {
  if (!(error instanceof APIError)) return null;
  if (
    error.status === 429 &&
    (error.code === 'insufficient_quota' || /credit|quota/i.test(error.message))
  ) {
    return {
      message:
        'AI 사용 크레딧이 부족해 처리할 수 없습니다. 관리자에게 알려 주세요.',
      retryable: false,
    };
  }
  if (error.status === 401 || error.status === 403) {
    return {
      message: 'AI 서비스 키 설정에 문제가 있습니다. 관리자에게 알려 주세요.',
      retryable: false,
    };
  }
  if (error.status === 429) {
    return {
      message: 'AI 요청이 몰려 있습니다. 잠시 후 다시 시도해 주세요.',
      retryable: true,
    };
  }
  return {
    message:
      'AI 서비스에 일시적인 문제가 있습니다. 잠시 후 다시 시도해 주세요.',
    retryable: true,
  };
}
