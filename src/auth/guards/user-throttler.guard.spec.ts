import { Controller, HttpCode, INestApplication, Post } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { JWT_REFRESH_SECRET } from '../infrastructure/jwt/jwt-secrets.provider';
import { UserThrottlerGuard } from './user-throttler.guard';

const SECRET = 'refresh-secret';

@Controller()
@Throttle({ default: { limit: 2, ttl: 60_000 } })
class FakeAuthController {
  @Post('reissue')
  @HttpCode(200)
  reissue() {}

  @Post('login')
  @HttpCode(200)
  login() {}
}

describe('UserThrottlerGuard', () => {
  let app: INestApplication<App>;
  let jwt: JwtService;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        JwtModule.register({}),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]),
      ],
      controllers: [FakeAuthController],
      providers: [
        { provide: JWT_REFRESH_SECRET, useValue: SECRET },
        { provide: APP_GUARD, useClass: UserThrottlerGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    jwt = moduleRef.get(JwtService);
  });

  afterEach(() => app.close());

  const token = (sub: string, secret = SECRET) =>
    jwt.sign({ sub, loginId: sub, sessionId: 's' }, { secret });
  const post = (path: string, bearer?: string) => {
    const req = request(app.getHttpServer()).post(path);
    return bearer ? req.set('Authorization', `Bearer ${bearer}`) : req;
  };

  it('/reissue는 검증한 리프레시 토큰의 사용자별로 세어, 같은 IP의 다른 사용자를 막지 않는다', async () => {
    await post('/reissue', token('1')).expect(200);
    await post('/reissue', token('1')).expect(200);
    await post('/reissue', token('1')).expect(429);

    await post('/reissue', token('2')).expect(200);
  });

  it('서명이 틀린 토큰은 IP로 세어, 값을 바꿔 가며 제한을 피할 수 없다', async () => {
    await post('/reissue', token('1', 'forged')).expect(200);
    await post('/reissue', token('2', 'forged')).expect(200);
    await post('/reissue', token('3', 'forged')).expect(429);
  });

  it('로그인은 토큰을 보내도 IP로 센다', async () => {
    await post('/login', token('1')).expect(200);
    await post('/login', token('2')).expect(200);
    await post('/login', token('3')).expect(429);
  });

  it('429 응답에 Retry-After를 붙인다', async () => {
    await post('/login').expect(200);
    await post('/login').expect(200);
    const res = await post('/login').expect(429);
    expect(res.headers['retry-after']).toBeDefined();
  });
});
