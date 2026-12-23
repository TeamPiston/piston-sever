import { Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  ThrottlerStorage,
} from '@nestjs/throttler';
import { JWT_REFRESH_SECRET } from '../infrastructure/jwt/jwt-secrets.provider';
import { JwtPayload } from '../types/jwt-payload.interface';

/** RefreshTokenGuard를 쓰는 경로. 전역 가드가 먼저 돌아 req.user가 비어 있다. */
const REFRESH_TOKEN_ROUTES = new Set(['/reissue', '/logout']);

/**
 * 로그인한 요청은 사용자별로, 그 외에는 IP별로 요청 수를 센다.
 * 학교망처럼 여러 사용자가 한 공인 IP를 같이 쓰면 IP 기준 제한은 서로를 막기 때문이다.
 * AccessTokenGuard 뒤에 등록해야 req.user가 채워져 있다.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    private readonly jwtService: JwtService,
    @Inject(JWT_REFRESH_SECRET) private readonly refreshSecret: string,
  ) {
    super(options, storage, reflector);
  }

  protected getTracker(req: Record<string, unknown>): Promise<string> {
    const userId =
      (req.user as { userId?: string } | undefined)?.userId ??
      this.refreshTokenUserId(req);
    return userId ? Promise.resolve(`user:${userId}`) : super.getTracker(req);
  }

  /**
   * /reissue·/logout은 서명을 검증한 리프레시 토큰의 사용자로 센다.
   * 검증하지 않은 값을 쓰면 값을 바꿔 가며 제한을 피할 수 있어, 실패하면 IP로 센다.
   */
  private refreshTokenUserId(req: Record<string, unknown>): string | undefined {
    const path = (req.route as { path?: string } | undefined)?.path;
    if (!path || !REFRESH_TOKEN_ROUTES.has(path)) return undefined;
    const header = (req.headers as Record<string, string | undefined>)
      ?.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) return undefined;
    try {
      return this.jwtService.verify<JwtPayload>(token, {
        secret: this.refreshSecret,
      }).sub;
    } catch {
      return undefined;
    }
  }
}
