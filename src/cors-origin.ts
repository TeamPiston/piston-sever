/**
 * CORS_ORIGIN 환경변수를 `enableCors`의 origin 옵션으로 변환한다.
 * 미설정이면 전체 허용('*'), 설정되어 있으면 쉼표로 구분된 허용 목록을 반환한다.
 * `/.../`로 감싼 항목은 정규식으로 바꿔, 배포마다 주소가 바뀌는 Vercel 프리뷰를 허용할 수 있다.
 * ('*'를 배열에 넣으면 cors가 문자열 "*"와 그대로 비교해 모든 Origin을 거부한다.)
 */
export function resolveCorsOrigin(
  raw: string | undefined,
): string | (string | RegExp)[] {
  const origins = (raw ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (origins.length === 0 || origins.includes('*')) return '*';
  return origins.map((origin) =>
    origin.length > 2 && origin.startsWith('/') && origin.endsWith('/')
      ? new RegExp(origin.slice(1, -1))
      : origin,
  );
}
