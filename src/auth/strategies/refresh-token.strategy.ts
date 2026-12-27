import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import * as bcrypt from 'bcrypt';
import { Request } from 'express';
import Redis from 'ioredis';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { hashToken } from '../application/auth.service';
import { JWT_REFRESH_SECRET } from '../infrastructure/jwt/jwt-secrets.provider';
import {
  pendingRefreshTokenKey,
  previousRefreshTokenKey,
  refreshTokenKey,
} from '../infrastructure/redis/redis-keys';
import { REDIS_CLIENT } from '../infrastructure/redis/redis.provider';
import { JwtPayload } from '../types/jwt-payload.interface';

/**
 * 요청 토큰이 세션의 어느 저장 토큰과 맞았는지. `current`는 사용 중인 토큰, `pending`은 발급만 하고
 * 아직 쓰지 않은 새 토큰이다. null이면 방금 교체된 직전 토큰이라 재발급 때 교체하지 않는다.
 */
export type RefreshTokenMatch = {
  slot: 'current' | 'pending';
  hash: string;
} | null;

/**
 * 리프레시 토큰(Bearer)을 검증하는 Passport 전략('jwt-refresh').
 * Redis에 저장된 해시와 요청 토큰을 비교하여 유효성을 확인한다.
 */
@Injectable()
export class RefreshTokenStrategy extends PassportStrategy(
  Strategy,
  'jwt-refresh',
) {
  constructor(
    @Inject(JWT_REFRESH_SECRET) refreshTokenSecret: string,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: refreshTokenSecret,
      passReqToCallback: true,
    });
  }

  /**
   * 요청의 리프레시 토큰을 세션의 새 토큰(pending) → 사용 중 토큰(current) → 직전 토큰(previous, 유예 60초)
   * 순서로 비교해 검증한다. 어느 것과도 맞지 않는 토큰(교체가 끝난 옛 토큰)이 다시 쓰이면
   * 탈취로 보고 그 세션을 폐기한 뒤 UnauthorizedException을 던진다.
   */
  async validate(req: Request, payload: JwtPayload) {
    const refreshToken = ExtractJwt.fromAuthHeaderAsBearerToken()(req);
    const keys = [
      pendingRefreshTokenKey(payload.sub, payload.sessionId),
      refreshTokenKey(payload.sub, payload.sessionId),
      previousRefreshTokenKey(payload.sub, payload.sessionId),
    ];
    const [pending, current, previous] = await this.redis.mget(...keys);
    if (!refreshToken || (!pending && !current)) {
      throw new UnauthorizedException('유효하지 않은 토큰입니다.');
    }

    let match: RefreshTokenMatch;
    if (pending && (await matchesHash(refreshToken, pending))) {
      match = { slot: 'pending', hash: pending };
    } else if (current && (await matchesHash(refreshToken, current))) {
      match = { slot: 'current', hash: current };
    } else if (previous && (await matchesHash(refreshToken, previous))) {
      match = null;
    } else {
      await this.redis.del(...keys);
      throw new UnauthorizedException('유효하지 않은 토큰입니다.');
    }

    return {
      userId: payload.sub,
      loginId: payload.loginId,
      sessionId: payload.sessionId,
      refreshToken,
      match,
    };
  }
}

/**
 * 저장된 해시와 토큰을 비교한다.
 * shortcut: 배포 전 로그인한 세션은 bcrypt 해시라 그대로 받는다. 새 토큰을 처음 쓸 때 SHA-256으로 바뀌므로
 * 프론트가 새 토큰을 저장하도록 배포되고 7일 뒤 bcrypt 분기를 지운다.
 */
function matchesHash(token: string, storedHash: string): Promise<boolean> {
  return storedHash.startsWith('$2')
    ? bcrypt.compare(token, storedHash)
    : Promise.resolve(storedHash === hashToken(token));
}
