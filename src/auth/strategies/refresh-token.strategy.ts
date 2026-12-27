import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import * as bcrypt from 'bcrypt';
import { Request } from 'express';
import Redis from 'ioredis';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { hashToken } from '../application/auth.service';
import { JWT_REFRESH_SECRET } from '../infrastructure/jwt/jwt-secrets.provider';
import {
  previousRefreshTokenKey,
  refreshTokenKey,
} from '../infrastructure/redis/redis-keys';
import { REDIS_CLIENT } from '../infrastructure/redis/redis.provider';
import { JwtPayload } from '../types/jwt-payload.interface';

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
   * 요청의 리프레시 토큰과 Redis에 저장된 해시를 비교해 검증한다.
   * 방금 교체된 토큰이면 유예 시간 동안만 받아 주고(`currentHash: null`, 재발급 시 교체하지 않음),
   * 그보다 오래된 토큰이 다시 쓰이면 탈취로 보고 그 세션을 폐기한 뒤 UnauthorizedException을 던진다.
   */
  async validate(req: Request, payload: JwtPayload) {
    const refreshToken = ExtractJwt.fromAuthHeaderAsBearerToken()(req);
    const key = refreshTokenKey(payload.sub, payload.sessionId);
    const previousKey = previousRefreshTokenKey(payload.sub, payload.sessionId);
    const [storedHash, previousHash] = await this.redis.mget(key, previousKey);
    if (!storedHash || !refreshToken) {
      throw new UnauthorizedException('유효하지 않은 토큰입니다.');
    }

    let currentHash: string | null = storedHash;
    if (!(await matchesHash(refreshToken, storedHash))) {
      if (!previousHash || !(await matchesHash(refreshToken, previousHash))) {
        await this.redis.del(key, previousKey);
        throw new UnauthorizedException('유효하지 않은 토큰입니다.');
      }
      currentHash = null;
    }

    return {
      userId: payload.sub,
      loginId: payload.loginId,
      sessionId: payload.sessionId,
      refreshToken,
      currentHash,
    };
  }
}

/**
 * 저장된 해시와 토큰을 비교한다.
 * shortcut: 배포 전 로그인한 세션은 bcrypt 해시라 그대로 받는다. 첫 재발급에서 SHA-256으로 바뀌므로 배포 7일 뒤 bcrypt 분기를 지운다.
 */
function matchesHash(token: string, storedHash: string): Promise<boolean> {
  return storedHash.startsWith('$2')
    ? bcrypt.compare(token, storedHash)
    : Promise.resolve(storedHash === hashToken(token));
}
