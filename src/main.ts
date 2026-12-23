import { Logger, ValidationPipe } from '@nestjs/common';
import axios from 'axios';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { resolveCorsOrigin } from './cors-origin';
import { resolveTrustProxy } from './trust-proxy';

/**
 * NestJS 애플리케이션을 부트스트랩한다.
 * 전역 ValidationPipe(whitelist, transform)를 등록하고 PORT 환경변수(기본 3000)로 서버를 실행한다.
 */
async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const configService = app.get(ConfigService);
  // 리버스 프록시 뒤에서 req.ip(레이트 리밋 기준)가 실제 사용자 IP가 되도록 한다.
  app.set(
    'trust proxy',
    resolveTrustProxy(configService.get<string>('TRUST_PROXY')),
  );
  // shortcut: CORS_ORIGIN 미설정 시 전체 허용('*'). 쿠키 대신 Bearer 토큰만 쓰므로
  // 당장은 안전하지만, 운영 배포 시 실제 프런트 도메인으로 좁혀야 함.
  app.enableCors({
    origin: resolveCorsOrigin(configService.get<string>('CORS_ORIGIN')),
    // 429 뒤 언제 다시 시도할지 프론트가 읽을 수 있게 한다.
    exposedHeaders: ['Retry-After'],
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  // 배포 시 SIGTERM을 받으면 큐 워커·DB 연결을 정리하고 종료한다.
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000);
}

// 프린터·Meshy 호출이 응답 없이 멈추면 큐 워커가 영원히 묶인다. 개별 timeout이 없는 호출의 상한.
axios.defaults.timeout = 2 * 60_000;
// 워커 이벤트 핸들러 등에서 놓친 rejection 하나로 프로세스 전체가 죽지 않게 한다.
process.on('unhandledRejection', (reason) => {
  new Logger('Process').error('처리되지 않은 Promise 거부', reason);
});
bootstrap().catch((error) => {
  new Logger('Bootstrap').error('서버 시작 실패', error);
  process.exit(1);
});
