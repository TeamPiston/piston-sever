import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { FilesService } from '../src/files/application/files.service';

describe('저장소 파일 다운로드 (e2e)', () => {
  let app: INestApplication<App>;
  let files: FilesService;
  const bucket = process.env.MINIO_BUCKET ?? 'piston-files';
  const key = `meshy/e2e/${Date.now()}.stl`;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    files = app.get(FilesService);
  });

  afterAll(async () => {
    await files.removeObjects([key]);
    await app.close();
  });

  it('업로드한 파일을 인증 없이 같은 경로로 내려준다', async () => {
    const url = await files.uploadBuffer(
      key,
      Buffer.from('solid e2e'),
      'model/stl',
    );
    expect(url.endsWith(`/${bucket}/${key}`)).toBe(true);

    const res = await request(app.getHttpServer())
      .get(`/files/${bucket}/${key}`)
      .responseType('blob')
      .expect(200);
    expect(res.headers['content-type']).toContain('model/stl');
    expect(res.headers['cache-control']).toContain('immutable');
    expect(Buffer.from(res.body as Buffer).toString()).toBe('solid e2e');

    // Meshy 모델 출력이 쓰는 존재 확인·다운로드
    expect(await files.exists(key)).toBe(true);
    expect(await files.exists('meshy/none.stl')).toBe(false);
    expect((await files.downloadBuffer(key)).toString()).toBe('solid e2e');
  });

  it('없는 파일이나 다른 버킷은 404', async () => {
    await request(app.getHttpServer())
      .get(`/files/${bucket}/meshy/none.stl`)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/files/other-bucket/${key}`)
      .expect(404);
  });
});
