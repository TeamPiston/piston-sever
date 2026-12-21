import { IsOptional, Matches } from 'class-validator';

export class ColorPreviewQueryDto {
  /** 미리 볼 본인 Meshy 생성 작업 id. */
  @Matches(/^[A-Za-z0-9-]{1,64}$/, {
    message: 'meshyTaskId 형식이 올바르지 않습니다.',
  })
  meshyTaskId: string;

  /** 출력할 등록 프린터 id. 생략하면 서버 기본 프린터. */
  @IsOptional()
  @Matches(/^\d+$/, { message: 'printerId는 숫자 문자열이어야 합니다.' })
  printerId?: string;
}
