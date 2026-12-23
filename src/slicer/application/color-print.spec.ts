import { strFromU8, unzipSync } from 'fflate';
import * as jpeg from 'jpeg-js';
import {
  buildPainted3mf,
  estimatedSeconds,
  filamentGrams,
  hexToRgb,
  orientForPrint,
  paintCode,
  paintTriangles,
  parseGlb,
  projectSettingsFor,
  smoothLabels,
  TexturedMesh,
  useBoxSlot,
} from './color-print';
import { qidiSettings } from './print-settings';

/** 왼쪽 절반 회색, 오른쪽 절반 분홍인 4x2 텍스처에 삼각형 두 개(각각 한쪽 절반)를 붙인 메시. */
function twoColorMesh(
  left = [150, 150, 150],
  right = [240, 160, 180],
): TexturedMesh {
  const data = new Uint8Array(4 * 2 * 4);
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 4; x++) {
      const [r, g, b] = x < 2 ? left : right;
      data.set([r, g, b, 255], (y * 4 + x) * 4);
    }
  }
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
    // 삼각형 0은 u≈0.1, 삼각형 1은 u≈0.9
    uvs: new Float32Array([0.1, 0.5, 0.1, 0.5, 0.1, 0.5, 0.9, 0.5]),
    indices: new Uint32Array([0, 1, 2, 3, 3, 3]),
    texture: { width: 4, height: 2, data },
  };
}

const PALETTE = [
  { slot: 0, rgb: hexToRgb('#FAFAFA') },
  { slot: 1, rgb: hexToRgb('#F2A7B9') },
  { slot: 3, rgb: hexToRgb('#060606') },
];

describe('color-print', () => {
  it('통째로 칠한 삼각형의 paint_color 코드', () => {
    expect([1, 2, 3, 4].map(paintCode)).toEqual(['4', '8', '0C', '1C']);
  });

  it('그림자 진 회색은 분홍이 아니라 흰색, 분홍은 분홍으로 칠한다', () => {
    expect(Array.from(paintTriangles(twoColorMesh(), PALETTE, 0))).toEqual([
      0, 1,
    ]);
  });

  it('색 또렷하게를 켜면 어두운 남색·적갈색을 회색·검정이 아니라 Box의 파랑·빨강으로 칠한다', () => {
    // 실제 Box 색(회색, 빨강, 파랑, 검정)과 Meshy 스파이더맨 텍스처의 다리·그림자 색
    const box = ['#898F8B', '#FF362D', '#1714B0', '#060606'].map(
      (hex, slot) => ({ slot, rgb: hexToRgb(hex) }),
    );
    const mesh = twoColorMesh([48, 80, 96], [96, 40, 36]);
    expect(Array.from(paintTriangles(mesh, box, 0, true))).toEqual([2, 1]);
    // 기본은 가장 가까운 색(회색·검정)
    expect(Array.from(paintTriangles(mesh, box, 0))).toEqual([0, 3]);
  });

  it('작은 얼룩은 이웃 다수결로 정리한다', () => {
    // 꼭짓점 0을 공유하는 부채꼴 삼각형 4개 중 하나만 다른 색
    const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5]);
    const labels = new Uint8Array([0, 1, 0, 0]);
    expect(Array.from(smoothLabels(indices, labels, 2, 1))).toEqual([
      0, 0, 0, 0,
    ]);
  });

  it('부조형은 앞면이 위로, 그 외는 세워서 가장 긴 변을 맞추고 판 가운데 바닥에 놓는다', () => {
    const bounds = (p: Float32Array) => {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      p.forEach((v, i) => {
        min[i % 3] = Math.min(min[i % 3], v);
        max[i % 3] = Math.max(max[i % 3], v);
      });
      return { min, size: [0, 1, 2].map((a) => +(max[a] - min[a]).toFixed(3)) };
    };
    // GLB 좌표: 폭 2, 키 4, 두께 0.5 → 부조형
    const relief = bounds(
      orientForPrint(new Float32Array([0, 0, 0, 2, 4, 0.5]), 80),
    );
    expect(relief.size).toEqual([40, 80, 10]);
    expect(relief.min[2]).toBe(0);
    // GLB 좌표: 폭 2, 키 4, 두께 2 → 세움(키가 Z)
    const statue = bounds(
      orientForPrint(new Float32Array([0, 0, 0, 2, 4, 2]), 80),
    );
    expect(statue.size).toEqual([40, 40, 80]);
    expect(statue.min[2]).toBe(0);
  });

  it('프로젝트 설정의 모든 필라멘트를 첫 필라멘트 설정으로 맞추고 Box 색과 넉넉한 퍼지 양을 넣는다', () => {
    const settings = projectSettingsFor(
      {
        filament_colour: ['#111111', '#222222', '#333333'],
        filament_type: ['PLA', 'PLA', 'PETG'],
        nozzle_temperature: ['220', '220', '250'],
        flush_volumes_matrix: [
          '0',
          '100',
          '300',
          '100',
          '0',
          '200',
          '50',
          '60',
          '0',
        ],
      },
      ['#FAFAFA', undefined as unknown as string, '#060606'],
    );
    expect(settings.filament_type).toEqual(['PLA', 'PLA', 'PLA']);
    expect(settings.nozzle_temperature).toEqual(['220', '220', '220']);
    expect(settings.filament_colour).toEqual(['#FAFAFA', '#222222', '#060606']);
    expect(settings.flush_volumes_matrix).toEqual([
      '0',
      '300',
      '300',
      '300',
      '0',
      '300',
      '300',
      '300',
      '0',
    ]);
  });

  it('세부 출력 설정을 공정 값은 그대로, 필라멘트 값은 모든 필라멘트에 넣는다', () => {
    const settings = projectSettingsFor(
      {
        filament_colour: ['#111111', '#222222'],
        nozzle_temperature: ['220', '220'],
        layer_height: '0.2',
        flush_volumes_matrix: ['0', '100', '100', '0'],
      },
      [],
      qidiSettings(true, {
        layerHeight: 0.12,
        nozzleTemp: 205,
        supportType: 'normal',
      }),
    );
    expect(settings).toMatchObject({
      layer_height: '0.12',
      enable_support: '1',
      support_type: 'normal(auto)',
      nozzle_temperature: ['205', '205'],
    });
  });

  it('가장 많이 쓴 색을 기본 필라멘트로 두고 나머지만 paint_color로 칠한 3MF를 만든다', () => {
    const zip = buildPainted3mf(
      new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
      new Uint32Array([0, 1, 2, 1, 3, 2, 0, 2, 3]),
      new Uint8Array([2, 2, 0]),
      [1, 2, 4],
      { print_settings_id: 'x' },
    );
    const files = unzipSync(new Uint8Array(zip));
    const model = strFromU8(files['3D/3dmodel.model']);
    expect(model.match(/paint_color="4"/g)).toHaveLength(1);
    expect(model).not.toContain('paint_color="1C"');
    expect(strFromU8(files['Metadata/model_settings.config'])).toContain(
      '<metadata key="extruder" value="4"/>',
    );
    expect(
      JSON.parse(strFromU8(files['Metadata/project_settings.config'])),
    ).toEqual({ print_settings_id: 'x' });
  });

  it('단색 G-code의 시작 칸과 첫 도구를 고른 Box 칸으로 바꾼다', () => {
    const gcode =
      'G28\nBOX_PRINT_START EXTRUDER=0 HOTENDTEMP=240\nM400\nT0\nG1 X1';
    expect(useBoxSlot(gcode, 3)).toBe(
      'G28\nBOX_PRINT_START EXTRUDER=3 HOTENDTEMP=240\nM400\nT3\nG1 X1',
    );
    expect(useBoxSlot(gcode, 0)).toBe(gcode);
    expect(() => useBoxSlot('G28', 1)).toThrow();
  });

  it('G-code 머리말의 예상 시간을 초로 읽는다', () => {
    expect(
      estimatedSeconds(
        '; model printing time: 7h 50m 42s; total estimated time: 7h 53m 19s\n',
      ),
    ).toBe(7 * 3600 + 53 * 60 + 19);
    expect(estimatedSeconds('; total estimated time: 32m 41s')).toBe(1961);
    expect(estimatedSeconds('G28')).toBeNull();
  });

  it('필라멘트별 사용량(g)을 합친다', () => {
    expect(
      filamentGrams('; total filament weight [g] : 457.39,269.90,243.63\n'),
    ).toBeCloseTo(970.92);
    expect(filamentGrams('; total filament weight [g] : 45.5')).toBe(45.5);
    expect(filamentGrams('G28')).toBeNull();
  });

  it('GLB에서 위치·UV·인덱스와 JPEG 텍스처를 읽는다', () => {
    const glb = tinyGlb();
    const mesh = parseGlb(glb);
    expect(Array.from(mesh.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(Array.from(mesh.uvs)).toEqual([0, 0, 1, 0, 0, 1]);
    expect(Array.from(mesh.indices)).toEqual([0, 1, 2]);
    expect([mesh.texture.width, mesh.texture.height]).toEqual([2, 2]);
  });
});

/** 삼각형 하나와 2x2 JPEG 텍스처만 있는 최소 GLB. */
function tinyGlb(): Buffer {
  const positions = Buffer.from(
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer,
  );
  const uvs = Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1]).buffer);
  const indices = Buffer.from(new Uint32Array([0, 1, 2]).buffer);
  const image = jpeg.encode(
    { data: Buffer.alloc(2 * 2 * 4, 200), width: 2, height: 2 },
    90,
  ).data;
  const pad = (b: Buffer) =>
    Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
  const parts = [positions, uvs, indices, pad(image)];
  const views: { byteOffset: number; byteLength: number }[] = [];
  let offset = 0;
  for (const part of parts) {
    views.push({ byteOffset: offset, byteLength: part.length });
    offset += part.length;
  }
  views[3].byteLength = image.length;
  const json = {
    asset: { version: '2.0' },
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0, TEXCOORD_0: 1 },
            indices: 2,
            material: 0,
          },
        ],
      },
    ],
    accessors: [
      { bufferView: 0, count: 3, componentType: 5126, type: 'VEC3' },
      { bufferView: 1, count: 3, componentType: 5126, type: 'VEC2' },
      { bufferView: 2, count: 3, componentType: 5125, type: 'SCALAR' },
    ],
    bufferViews: views,
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ bufferView: 3, mimeType: 'image/jpeg' }],
  };
  const jsonChunk = Buffer.from(JSON.stringify(json));
  const jsonPadded = Buffer.concat([
    jsonChunk,
    Buffer.alloc((4 - (jsonChunk.length % 4)) % 4, 0x20),
  ]);
  const bin = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  const chunk = (type: number, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(body.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, body]);
  };
  const out = Buffer.concat([
    header,
    chunk(0x4e4f534a, jsonPadded),
    chunk(0x004e4942, bin),
  ]);
  out.writeUInt32LE(out.length, 8);
  return out;
}
