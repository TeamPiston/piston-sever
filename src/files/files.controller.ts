import {
  Controller,
  Get,
  NotFoundException,
  Param,
  StreamableFile,
} from '@nestjs/common';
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
  @Public()
  @Get(':bucket/*key')
  async download(
    @Param('bucket') bucket: string,
    @Param('key') key: string | string[],
  ): Promise<StreamableFile> {
    const object = await this.filesService.openObject(
      bucket,
      Array.isArray(key) ? key.join('/') : key,
    );
    if (!object) {
      throw new NotFoundException('파일을 찾을 수 없습니다.');
    }
    return new StreamableFile(object.stream, {
      type: object.contentType,
      length: object.size,
    });
  }
}
