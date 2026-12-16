import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * 로그인한 요청은 사용자별로, 그 외에는 IP별로 요청 수를 센다.
 * 학교망처럼 여러 사용자가 한 공인 IP를 같이 쓰면 IP 기준 제한은 서로를 막기 때문이다.
 * AccessTokenGuard 뒤에 등록해야 req.user가 채워져 있다.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, unknown>): Promise<string> {
    const userId = (req.user as { userId?: string } | undefined)?.userId;
    return userId ? Promise.resolve(`user:${userId}`) : super.getTracker(req);
  }
}
