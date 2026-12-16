/**
 * 크기·원점이 제각각인 STL(Meshy 등)을 출력 가능한 형태로 맞춘다.
 * 가장 긴 변을 targetSizeMm로 비례 축소/확대하고, XY 중심을 원점에, 바닥을 z=0에 놓는다.
 * CuraEngine CLI는 원점을 출력판 가운데로 보므로 모델이 판 가운데 바닥에 놓인다.
 * 결과는 binary STL이다.
 */
export function normalizeStl(input: Buffer, targetSizeMm: number): Buffer {
  const vertices = readVertices(input);
  if (vertices.length === 0 || vertices.length % 9 !== 0) {
    throw new Error('STL에서 삼각형을 읽지 못했습니다.');
  }

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i++) {
    const axis = i % 3;
    min[axis] = Math.min(min[axis], vertices[i]);
    max[axis] = Math.max(max[axis], vertices[i]);
  }
  const longest = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!(longest > 0) || !Number.isFinite(longest)) {
    throw new Error('STL 크기가 0이거나 올바르지 않습니다.');
  }
  const scale = targetSizeMm / longest;
  const offset = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]];

  const triangles = vertices.length / 9;
  const out = Buffer.alloc(84 + triangles * 50);
  out.writeUInt32LE(triangles, 80);
  for (let t = 0; t < triangles; t++) {
    // 법선은 0으로 두면 슬라이서가 꼭짓점 순서로 다시 계산한다.
    const base = 84 + t * 50 + 12;
    for (let v = 0; v < 9; v++) {
      const value = (vertices[t * 9 + v] - offset[v % 3]) * scale;
      out.writeFloatLE(value, base + v * 4);
    }
  }
  return out;
}

function readVertices(input: Buffer): number[] {
  if (input.length >= 84) {
    const count = input.readUInt32LE(80);
    if (84 + count * 50 === input.length) {
      const vertices = new Array<number>(count * 9);
      for (let t = 0; t < count; t++) {
        for (let v = 0; v < 9; v++) {
          vertices[t * 9 + v] = input.readFloatLE(84 + t * 50 + 12 + v * 4);
        }
      }
      return vertices;
    }
  }
  const vertices: number[] = [];
  const pattern = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
  for (const match of input.toString('latin1').matchAll(pattern)) {
    vertices.push(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  return vertices;
}
