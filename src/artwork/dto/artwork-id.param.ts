import { Matches } from 'class-validator';

export class ArtworkIdParam {
  @Matches(/^\d{1,18}$/, { message: '작품 id는 숫자여야 합니다.' })
  id: string;
}
