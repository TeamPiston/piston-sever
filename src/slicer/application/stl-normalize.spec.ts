import { normalizeStl } from './stl-normalize';

function readTriangles(stl: Buffer): number[] {
  const count = stl.readUInt32LE(80);
  const values: number[] = [];
  for (let t = 0; t < count; t++) {
    for (let v = 0; v < 9; v++) {
      values.push(stl.readFloatLE(84 + t * 50 + 12 + v * 4));
    }
  }
  return values;
}

function bounds(values: number[]) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  values.forEach((value, i) => {
    min[i % 3] = Math.min(min[i % 3], value);
    max[i % 3] = Math.max(max[i % 3], value);
  });
  return { min, max };
}

// 원점에서 떨어진 1 x 0.5 x 2 크기 상자의 삼각형 두 개(꼭짓점 범위만 맞으면 된다).
const ascii = `solid meshy
facet normal 0 0 1
 outer loop
  vertex 10 20 5
  vertex 11 20 5
  vertex 11 20.5 7
 endloop
endfacet
facet normal 0 0 1
 outer loop
  vertex 10 20 5
  vertex 10 20.5 7
  vertex 11 20.5 7
 endloop
endfacet
endsolid meshy
`;

describe('normalizeStl', () => {
  it('가장 긴 변을 목표 크기로 맞추고 XY 가운데·바닥 z=0에 놓는다', () => {
    const out = normalizeStl(Buffer.from(ascii), 80);
    const { min, max } = bounds(readTriangles(out));

    expect(out.readUInt32LE(80)).toBe(2);
    expect(max[2] - min[2]).toBeCloseTo(80); // z가 2로 가장 길다 → 80mm
    expect(max[0] - min[0]).toBeCloseTo(40); // 비율 유지
    expect(min[2]).toBeCloseTo(0);
    expect(min[0] + max[0]).toBeCloseTo(0);
    expect(min[1] + max[1]).toBeCloseTo(0);
  });

  it('binary STL도 읽고, 다시 넣어도 결과가 같다', () => {
    const once = normalizeStl(Buffer.from(ascii), 80);
    const twice = normalizeStl(once, 80);

    expect(readTriangles(twice)).toEqual(readTriangles(once));
  });

  it('삼각형이 없거나 크기가 0이면 거부한다', () => {
    expect(() => normalizeStl(Buffer.from('solid empty'), 80)).toThrow();
    const flat = ascii.replace(/vertex [^\n]+/g, 'vertex 1 1 1');
    expect(() => normalizeStl(Buffer.from(flat), 80)).toThrow();
  });
});
