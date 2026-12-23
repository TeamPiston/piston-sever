import { IsOptional, IsString, MaxLength } from 'class-validator';

/** POST /meshy/image-to-3d의 multipart 글 필드. 이미지는 image 파일로 받는다. */
export class ImageTo3dDto {
  /** 색·질감 요청. Meshy texture_prompt 상한(800자)에 맞춘다. */
  @IsOptional()
  @IsString()
  @MaxLength(800)
  prompt?: string;
}
