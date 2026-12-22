import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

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

  /** multi면 Meshy 컬러 모델의 색을 프린터 Box에 꽂힌 PLA 색에 맞춰 여러 색으로 출력한다(meshyTaskId 필요). */
  @IsOptional()
  @IsIn(['single', 'multi'], {
    message: 'colorMode는 single 또는 multi입니다.',
  })
  colorMode?: 'single' | 'multi';

  /** 단색 출력에 쓸 프린터 Box 칸(0~3). 생략하면 1번 칸(0). 컬러 출력이면 무시한다. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  slot?: number;

  /** 가장 긴 변 길이(mm). Meshy 모델에만 적용, 생략하면 80. 상한은 X-Max 4 출력 높이(340mm). */
  @IsOptional()
  @IsInt()
  @Min(20)
  @Max(340)
  sizeMm?: number;

  /** 공중에 뜬 부분을 받치는 자동 서포트(tree). 생략하면 끔. */
  @IsOptional()
  @IsBoolean()
  support?: boolean;
}
