import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ThrottlerModule } from '@nestjs/throttler';
import { UserModule } from '../user/user.module';
import { AuthService } from './application/auth.service';
import { AuthController } from './auth.controller';
import { AccessTokenGuard } from './guards/access-token.guard';
import { RefreshTokenGuard } from './guards/refresh-token.guard';
import { UserThrottlerGuard } from './guards/user-throttler.guard';
import {
  jwtAccessSecretProvider,
  jwtRefreshSecretProvider,
} from './infrastructure/jwt/jwt-secrets.provider';
import { MailService } from './infrastructure/mail/mail.service';
import {
  REDIS_CLIENT,
  redisProvider,
} from './infrastructure/redis/redis.provider';
import { AccessTokenStrategy } from './strategies/access-token.strategy';
import { RefreshTokenStrategy } from './strategies/refresh-token.strategy';

/**
 * 인증/인가 관련 컨트롤러, 서비스, JWT 전략, 가드, Redis 및 메일 프로바이더를 구성하는 모듈.
 * 액세스 토큰 검증(AccessTokenGuard)과 사용자별 스로틀링(UserThrottlerGuard)을 APP_GUARD로 등록한다.
 */
@Module({
  imports: [
    ConfigModule,
    PassportModule,
    JwtModule.register({}),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 60 }]),
    UserModule,
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    MailService,
    redisProvider,
    jwtAccessSecretProvider,
    jwtRefreshSecretProvider,
    AccessTokenStrategy,
    RefreshTokenStrategy,
    AccessTokenGuard,
    RefreshTokenGuard,
    // 토큰 검증이 먼저 돌아야 스로틀이 사용자별로 셀 수 있다.
    { provide: APP_GUARD, useClass: AccessTokenGuard },
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
  ],
  exports: [AccessTokenGuard, AuthService, REDIS_CLIENT],
})
export class AuthModule {}
