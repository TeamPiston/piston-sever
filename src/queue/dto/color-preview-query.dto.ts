import { IsIn, IsOptional, Matches } from 'class-validator';

export class ColorPreviewQueryDto {
  /** 미리 볼 본인 Meshy 생성 작업 id. artworkId와 둘 중 하나. */
  @IsOptional()
  @Matches(/^[A-Za-z0-9-]{1,64}$/, {
    message: 'meshyTaskId 형식이 올바르지 않습니다.',
  })
  meshyTaskId?: string;

  /** 미리 볼 Feed 공개 작품 id. */
  @IsOptional()
  @Matches(/^\d{1,18}$/, { message: 'artworkId는 숫자 문자열이어야 합니다.' })
  artworkId?: string;

  /** 출력할 등록 프린터 id. 생략하면 서버 기본 프린터. */
  @IsOptional()
  @Matches(/^\d+$/, { message: 'printerId는 숫자 문자열이어야 합니다.' })
  printerId?: string;

  /** 출력의 settings.vividColors와 같게 보낸다. 쿼리라 문자열이다. */
  @IsOptional()
  @IsIn(['true', 'false'])
  vividColors?: 'true' | 'false';
}
