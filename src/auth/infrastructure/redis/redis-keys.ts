/**
 * 이메일 인증코드를 저장할 Redis 키를 생성한다.
 */
export function verificationCodeKey(email: string): string {
  return `email-verification:${email}`;
}

/**
 * 이메일 인증코드를 틀린 횟수를 저장할 Redis 키를 생성한다.
 */
export function verificationAttemptsKey(email: string): string {
  return `email-verification-attempts:${email}`;
}

/**
 * 로그인 아이디(정규화)별 연속 로그인 실패 횟수를 저장할 Redis 키를 생성한다.
 */
export function loginFailureKey(loginId: string): string {
  return `login-fail:${loginId.trim().toLowerCase()}`;
}

/**
 * 비밀번호 재설정 토큰(해시) → 사용자 ID를 저장할 Redis 키를 생성한다.
 */
export function passwordResetKey(tokenHash: string): string {
  return `password-reset:${tokenHash}`;
}

/**
 * 사용자별 현재 유효한 비밀번호 재설정 토큰 해시를 저장할 Redis 키를 생성한다.
 */
export function passwordResetUserKey(userId: string): string {
  return `password-reset-user:${userId}`;
}

/**
 * 사용자별 세션의 리프레시 토큰을 저장할 Redis 키를 생성한다.
 */
export function refreshTokenKey(userId: string, sessionId: string): string {
  return `refresh-token:${userId}:${sessionId}`;
}

/**
 * 발급했지만 클라이언트가 아직 쓰지 않은 새 리프레시 토큰의 해시를 저장할 Redis 키.
 * `refresh-token:{userId}:*` 패턴에 걸려 전체 세션 폐기 때 함께 지워진다.
 */
export function pendingRefreshTokenKey(
  userId: string,
  sessionId: string,
): string {
  return `${refreshTokenKey(userId, sessionId)}:pending`;
}

/**
 * 교체 직전 리프레시 토큰의 해시를 잠깐 보관할 Redis 키. 여러 탭이 동시에 재발급할 때 쓴다.
 */
export function previousRefreshTokenKey(
  userId: string,
  sessionId: string,
): string {
  return `${refreshTokenKey(userId, sessionId)}:previous`;
}
