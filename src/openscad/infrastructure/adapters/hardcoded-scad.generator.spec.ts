import { HardcodedScadGenerator } from './hardcoded-scad.generator';

describe('HardcodedScadGenerator', () => {
  it('이름에 줄바꿈이 있어도 주석을 벗어난 SCAD 줄을 만들지 않는다', async () => {
    const scad = await new HardcodedScadGenerator().generate(
      '고양이\nimport("/etc/passwd");\r\u2028sphere(1);',
    );

    expect(scad.split(/\r|\n|\u2028|\u2029/)).toEqual([
      '// prompt: 고양이 import("/etc/passwd");  sphere(1);',
      'cube([20, 20, 20]);',
    ]);
  });
});
