import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator';
import { FilesService } from './application/files.service';

/**
 * 저장소 파일(STL, 채팅 이미지)을 API 주소(https)로 내려준다.
 * MinIO 포트는 외부에 열려 있지 않고, https 페이지에서 http 주소는 브라우저가 막기 때문이다.
 * `MINIO_PUBLIC_URL`을 `<API 주소>/files`로 두면 업로드 URL이 이 경로를 가리킨다.
 */
@Controller('files')
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  // shortcut: 기존 MinIO 공개 URL과 같은 수준으로 인증 없이 내려준다. 비공개가 필요해지면 presigned URL로 바꾼다.
  // 미리보기·채팅 이미지가 한 화면에 여러 개 뜨므로 요청 수 제한에서 뺀다(학교망은 IP를 공유).
  @SkipThrottle()
  @Public()
  @Get(':bucket/*key')
  async download(
    @Param('bucket') bucket: string,
    @Param('key') key: string | string[],
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const object = await this.filesService.openObject(
      bucket,
      Array.isArray(key) ? key.join('/') : key,
    );
    if (!object) {
      throw new NotFoundException('파일을 찾을 수 없습니다.');
    }
    // 키에 uuid·작업 id가 들어가 내용이 바뀌지 않으므로 브라우저가 캐시해도 된다.
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    // 클라이언트가 중간에 끊으면 MinIO 스트림도 닫는다.
    res.on('close', () => object.stream.destroy());
    return new StreamableFile(object.stream, {
      type: object.contentType,
      length: object.size,
    });
  }
}
