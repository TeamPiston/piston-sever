import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreatePrintTaskDto } from './create-print-task.dto';

const errorsFor = async (settings: Record<string, unknown>) =>
  (
    await validate(
      plainToInstance(CreatePrintTaskDto, { artworkName: '고양이', settings }),
    )
  ).flatMap((error) => error.children?.map(({ property }) => property) ?? []);

describe('CreatePrintTaskDto 세부 출력 설정', () => {
  it('범위 안의 값은 통과한다', async () => {
    expect(
      await errorsFor({
        layerHeight: 0.12,
        infillDensity: 40,
        infillPattern: 'gyroid',
        nozzleTemp: 205,
        bedTemp: 60,
        brim: 'none',
      }),
    ).toEqual([]);
  });

  it('CLI가 조용히 기본값으로 바꾸는 모르는 값과 범위 밖 값은 거부한다', async () => {
    expect(
      await errorsFor({
        layerHeight: 0.5,
        infillPattern: 'bogus',
        nozzleTemp: 260,
        brim: 'mouse_ear',
      }),
    ).toEqual(['layerHeight', 'infillPattern', 'brim', 'nozzleTemp']);
  });
});

describe('CreatePrintTaskDto 작품명', () => {
  const failed = async (artworkName: string) =>
    (await validate(plainToInstance(CreatePrintTaskDto, { artworkName }))).map(
      ({ property }) => property,
    );

  it('줄바꿈·제어 문자나 100자를 넘는 이름은 거부한다', async () => {
    expect(await failed('고양이\ncube([1,1,1]);')).toEqual(['artworkName']);
    expect(await failed('고양이\u2028')).toEqual(['artworkName']);
    expect(await failed('가'.repeat(101))).toEqual(['artworkName']);
    expect(await failed('귀여운 고양이 (2)')).toEqual([]);
  });
});
