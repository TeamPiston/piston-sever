import { IsNotEmpty, IsOptional, IsString, Matches } from 'class-validator';

export class CreatePrintTaskDto {
  @IsString()
  @IsNotEmpty()
  artworkName: string;

  /** 출력할 등록 프린터 id. 생략하면 서버 기본 프린터로 보낸다. */
  @IsOptional()
  @Matches(/^\d+$/, { message: 'printerId는 숫자 문자열이어야 합니다.' })
  printerId?: string;

  /** 출력할 본인 Meshy 생성 작업 id(GET /meshy/tasks/:taskId의 taskId). 생략하면 artworkName으로 SCAD를 생성한다. */
  @IsOptional()
  @Matches(/^[A-Za-z0-9-]{1,64}$/, {
    message: 'meshyTaskId 형식이 올바르지 않습니다.',
  })
  meshyTaskId?: string;
}
