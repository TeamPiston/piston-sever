import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  IsNumber,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  INFILL_PATTERNS,
  PrintSettings,
} from '../../slicer/application/print-settings';

/** 세부 출력 설정. 범위는 X-Max 4 0.4mm 노즐·PLA 기준이다. */
export class PrintSettingsDto implements PrintSettings {
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.08)
  @Max(0.32)
  layerHeight?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  infillDensity?: number;

  @IsOptional()
  @IsIn(INFILL_PATTERNS)
  infillPattern?: PrintSettings['infillPattern'];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  wallLoops?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  topLayers?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  bottomLayers?: number;

  @IsOptional()
  @IsIn(['tree', 'normal'])
  supportType?: 'tree' | 'normal';

  @IsOptional()
  @IsIn(['auto', 'none', 'outer'])
  brim?: 'auto' | 'none' | 'outer';

  @IsOptional()
  @IsBoolean()
  ironing?: boolean;

  /** PLA 권장 범위 */
  @IsOptional()
  @IsInt()
  @Min(190)
  @Max(240)
  nozzleTemp?: number;

  @IsOptional()
  @IsInt()
  @Min(40)
  @Max(80)
  bedTemp?: number;

  @IsOptional()
  @IsBoolean()
  vividColors?: boolean;
}

/** 출력 옵션(작품명 제외). 출력 요청과 예상 시간 계산이 같이 쓴다. */
export class PrintOptionsDto {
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

  /** 출력할 Feed 공개 작품 id(GET /api/artworks의 id). meshyTaskId와 함께 보낼 수 없다. */
  @IsOptional()
  @Matches(/^\d{1,18}$/, { message: 'artworkId는 숫자 문자열이어야 합니다.' })
  artworkId?: string;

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

  /** 층 높이·채움·벽·온도 등 세부 출력 설정. 생략한 값은 QIDI 공식 설정(0.20mm Standard)을 따른다. */
  @IsOptional()
  @ValidateNested()
  @Type(() => PrintSettingsDto)
  settings?: PrintSettingsDto;
}

export class CreatePrintTaskDto extends PrintOptionsDto {
  /** SCAD 주석에 들어가므로 줄바꿈 등 제어 문자는 받지 않는다. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Matches(/^[^\p{Cc}\u2028\u2029]*$/u, {
    message: 'artworkName에 줄바꿈 등 제어 문자를 넣을 수 없습니다.',
  })
  artworkName: string;
}
