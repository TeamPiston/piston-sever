import { strToU8, zipSync } from 'fflate';
import * as jpeg from 'jpeg-js';

/** 텍스처를 입힌 삼각형 메시(Meshy GLB의 단일 프리미티브). */
export interface TexturedMesh {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  texture: { width: number; height: number; data: Uint8Array };
}

/** QIDI Box 한 칸. slot은 0부터, 칠할 때 쓰는 필라멘트 번호는 slot + 1이다. */
export interface ColorSlot {
  slot: number;
  rgb: [number, number, number];
}

const GLB_MAGIC = 0x46546c67;
const CHROMA_WEIGHT = 4;
/** 이 채도(Lab C) 이상인 텍스처 색은 색조가 비슷한 유채색 필라멘트 중에서 고른다. */
const HUE_FIRST_CHROMA = 12;
/** 유채색 필라멘트로 보는 채도와, 같은 색 계열로 보는 색조 차이(도). */
const VIVID_CHROMA = 20;
const HUE_WINDOW = (75 * Math.PI) / 180;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

interface GltfJson {
  meshes: {
    primitives: {
      attributes: { POSITION: number; TEXCOORD_0?: number };
      indices?: number;
      material?: number;
    }[];
  }[];
  accessors: { bufferView: number; byteOffset?: number; count: number }[];
  bufferViews: { byteOffset?: number; byteLength: number }[];
  materials?: {
    pbrMetallicRoughness?: { baseColorTexture?: { index: number } };
  }[];
  textures?: { source: number }[];
  images?: { bufferView: number; mimeType: string }[];
}

/**
 * Meshy GLB에서 첫 메시의 위치·UV·인덱스와 기본 색 텍스처(JPEG)를 읽는다.
 * shortcut: 노드 변환·여러 프리미티브·PNG 텍스처는 다루지 않는다(Meshy 결과는 단일 메시·JPEG), 다른 출처를 받으면 확장.
 */
export function parseGlb(glb: Buffer): TexturedMesh {
  if (glb.readUInt32LE(0) !== GLB_MAGIC)
    throw new Error('GLB 파일이 아닙니다.');
  let offset = 12;
  let json: GltfJson | null = null;
  let bin: Buffer | null = null;
  while (offset < glb.length) {
    const length = glb.readUInt32LE(offset);
    const type = glb.readUInt32LE(offset + 4);
    const body = glb.subarray(offset + 8, offset + 8 + length);
    if (type === CHUNK_JSON)
      json = JSON.parse(body.toString('utf8')) as GltfJson;
    if (type === CHUNK_BIN) bin = body;
    offset += 8 + length;
  }
  if (!json || !bin) throw new Error('GLB에 JSON/BIN 청크가 없습니다.');
  const gltf = json;
  const data = bin;

  const view = (index: number) => {
    const bufferView = gltf.bufferViews[index];
    const start = bufferView.byteOffset ?? 0;
    return data.subarray(start, start + bufferView.byteLength);
  };
  const accessor = <T>(
    index: number,
    Type: { new (b: ArrayBuffer): T },
    size: number,
  ): T => {
    const acc = gltf.accessors[index];
    const bytes = view(acc.bufferView).subarray(acc.byteOffset ?? 0);
    // 정렬을 맞추려고 필요한 만큼 복사한다.
    const copy = new Uint8Array(acc.count * size * 4);
    copy.set(bytes.subarray(0, copy.length));
    return new Type(copy.buffer);
  };

  const primitive = gltf.meshes[0]?.primitives[0];
  if (
    !primitive ||
    primitive.attributes.TEXCOORD_0 === undefined ||
    primitive.indices === undefined
  ) {
    throw new Error('GLB에 텍스처 좌표가 있는 메시가 없습니다.');
  }
  const textureIndex =
    gltf.materials?.[primitive.material ?? 0]?.pbrMetallicRoughness
      ?.baseColorTexture?.index;
  const image =
    textureIndex === undefined
      ? undefined
      : gltf.images?.[gltf.textures?.[textureIndex]?.source ?? -1];
  if (!image || image.mimeType !== 'image/jpeg') {
    throw new Error('GLB에 JPEG 색 텍스처가 없습니다.');
  }
  const decoded = jpeg.decode(view(image.bufferView), {
    useTArray: true,
    maxMemoryUsageInMB: 1024,
  });

  return {
    positions: accessor(primitive.attributes.POSITION, Float32Array, 3),
    uvs: accessor(primitive.attributes.TEXCOORD_0, Float32Array, 2),
    indices: accessor(primitive.indices, Uint32Array, 1),
    texture: {
      width: decoded.width,
      height: decoded.height,
      data: decoded.data,
    },
  };
}

/** sRGB → CIELAB. 사람 눈에 가까운 색 거리를 재려고 쓴다. */
function toLab([r, g, b]: [number, number, number]): [number, number, number] {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const f = (t: number) =>
    t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116;
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** 두 Lab 색의 색조 각도 차이(라디안, 0~π). */
function hueGap(
  [, a1, b1]: [number, number, number],
  [, a2, b2]: [number, number, number],
): number {
  const gap = Math.abs(Math.atan2(b1, a1) - Math.atan2(b2, a2));
  return gap > Math.PI ? 2 * Math.PI - gap : gap;
}

/**
 * 삼각형마다 텍스처 색(UV 중심)을 읽어 가장 가까운 칸 색의 번호(palette 인덱스)를 붙인다.
 * 작은 얼룩은 이웃 삼각형 다수결로 정리해 색 교체·출력 불가능한 점을 줄인다.
 */
export function paintTriangles(
  mesh: TexturedMesh,
  palette: ColorSlot[],
  smoothingPasses = 2,
  vividColors = false,
): Uint8Array {
  if (palette.length === 0) throw new Error('칠할 색이 없습니다.');
  const labs = palette.map(({ rgb }) => toLab(rgb));
  const all = labs.map((_, index) => index);
  const vivid = all.filter(
    (index) => Math.hypot(labs[index][1], labs[index][2]) >= VIVID_CHROMA,
  );
  const { uvs, indices, texture } = mesh;
  const triangles = indices.length / 3;
  const labels = new Uint8Array(triangles);
  const cache = new Map<number, number>();

  for (let t = 0; t < triangles; t++) {
    let u = 0;
    let v = 0;
    for (let k = 0; k < 3; k++) {
      const vertex = indices[t * 3 + k];
      u += uvs[vertex * 2];
      v += uvs[vertex * 2 + 1];
    }
    const wrap = (c: number) => c / 3 - Math.floor(c / 3);
    const px = Math.min(texture.width - 1, Math.floor(wrap(u) * texture.width));
    const py = Math.min(
      texture.height - 1,
      Math.floor(wrap(v) * texture.height),
    );
    const i = (py * texture.width + px) * 4;
    // 비슷한 색은 같은 결과라 6비트로 묶어 캐시한다.
    const key =
      ((texture.data[i] >> 2) << 12) |
      ((texture.data[i + 1] >> 2) << 6) |
      (texture.data[i + 2] >> 2);
    let best = cache.get(key);
    if (best === undefined) {
      const lab = toLab([
        texture.data[i],
        texture.data[i + 1],
        texture.data[i + 2],
      ]);
      let bestDistance = Infinity;
      best = 0;
      // 색 또렷하게(vividColors): 어두운 남색처럼 채도가 낮아도 색이 있는 곳은 같은 계열 Box 색으로 칠한다.
      // 갈색도 빨강으로 가므로 기본은 끈다(사용자가 미리보기를 보고 고른다).
      const sameHue =
        vividColors && Math.hypot(lab[1], lab[2]) >= HUE_FIRST_CHROMA
          ? vivid.filter((index) => hueGap(lab, labs[index]) <= HUE_WINDOW)
          : [];
      for (const index of sameHue.length ? sameHue : all) {
        const candidate = labs[index];
        // 색조(a·b) 차이를 밝기보다 크게 봐서, 그림자 진 회색이 분홍 같은 유채색으로 가지 않게 한다.
        const d =
          (lab[0] - candidate[0]) ** 2 +
          CHROMA_WEIGHT *
            ((lab[1] - candidate[1]) ** 2 + (lab[2] - candidate[2]) ** 2);
        if (d < bestDistance) {
          bestDistance = d;
          best = index;
        }
      }
      cache.set(key, best);
    }
    labels[t] = best;
  }

  return smoothLabels(indices, labels, palette.length, smoothingPasses);
}

/** 꼭짓점을 공유하는 이웃 삼각형 중 가장 많은 색으로 바꾼다(자기 자신 포함). */
export function smoothLabels(
  indices: Uint32Array,
  labels: Uint8Array,
  colorCount: number,
  passes: number,
): Uint8Array {
  if (passes <= 0) return labels;
  const triangles = labels.length;
  let vertexCount = 0;
  for (const index of indices) vertexCount = Math.max(vertexCount, index + 1);

  let current = labels;
  for (let pass = 0; pass < passes; pass++) {
    // 꼭짓점별 색 개수
    const counts = new Uint32Array(vertexCount * colorCount);
    for (let t = 0; t < triangles; t++) {
      for (let k = 0; k < 3; k++)
        counts[indices[t * 3 + k] * colorCount + current[t]]++;
    }
    const next = new Uint8Array(triangles);
    const votes = new Uint32Array(colorCount);
    for (let t = 0; t < triangles; t++) {
      votes.fill(0);
      for (let k = 0; k < 3; k++) {
        const base = indices[t * 3 + k] * colorCount;
        for (let c = 0; c < colorCount; c++) votes[c] += counts[base + c];
      }
      let best = current[t];
      for (let c = 0; c < colorCount; c++) if (votes[c] > votes[best]) best = c;
      next[t] = best;
    }
    current = next;
  }
  return current;
}

/**
 * GLB(Y가 위) 좌표를 출력 좌표(Z가 위, mm)로 바꾼다.
 * 깊이가 얕은 부조형(앞뒤 두께가 키의 40% 미만)은 앞면이 위로 오게 눕혀 색 교체가 윗층에만 생기게 한다.
 * 가장 긴 변을 sizeMm로 맞추고, 판 가운데 바닥(z=0)에 놓는다.
 */
export function orientForPrint(
  positions: Float32Array,
  sizeMm: number,
): Float32Array {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3], positions[i]);
    max[i % 3] = Math.max(max[i % 3], positions[i]);
  }
  const size = [0, 1, 2].map((a) => max[a] - min[a]);
  const relief = size[2] < 0.4 * Math.max(size[0], size[1]);
  const scale = sizeMm / Math.max(...size);
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
    // 부조형: 그대로(+Z가 앞면 → 위). 그 외: 세워서(GLB Y → 출력 Z, GLB Z → 출력 -Y).
    const [px, py, pz] = relief ? [x, y, z] : [x, -z, y];
    out[i] = px * scale;
    out[i + 1] = py * scale;
    out[i + 2] = pz * scale;
  }
  const outMin = [Infinity, Infinity, Infinity];
  const outMax = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < out.length; i++) {
    outMin[i % 3] = Math.min(outMin[i % 3], out[i]);
    outMax[i % 3] = Math.max(outMax[i % 3], out[i]);
  }
  const shift = [
    (outMin[0] + outMax[0]) / 2,
    (outMin[1] + outMax[1]) / 2,
    outMin[2],
  ];
  for (let i = 0; i < out.length; i++) out[i] -= shift[i % 3];
  return out;
}

/**
 * 삼각형 하나를 통째로 칠한 상태를 QIDI/Bambu 3MF paint_color 문자열로 바꾼다.
 * filament는 1부터. 1·2는 한 자리(4·8), 3 이상은 "C" 표식 뒤 (filament-3)을 앞에 붙인다(예: 3 → "0C").
 */
export function paintCode(filament: number): string {
  if (filament < 3) return (filament << 2).toString(16).toUpperCase();
  return `${(filament - 3).toString(16).toUpperCase()}C`;
}

/** 템플릿(QIDI Studio GUI 프로젝트 설정)을 Box 색에 맞춘다. 모든 필라멘트를 첫 필라멘트(PLA) 설정으로 맞춘다. */
export function projectSettingsFor(
  template: Record<string, unknown>,
  boxColors: string[],
  {
    process = {},
    filament = {},
  }: {
    process?: Record<string, string>;
    filament?: Record<string, string>;
  } = {},
): Record<string, unknown> {
  const filamentCount = (template.filament_colour as unknown[]).length;
  const settings: Record<string, unknown> = { ...template };
  const positional = new Set([
    'filament_colour',
    'filament_self_index',
    'filament_map',
    'filament_volume_map',
    'filament_nozzle_map',
  ]);
  for (const [key, value] of Object.entries(template)) {
    if (
      Array.isArray(value) &&
      value.length === filamentCount &&
      !positional.has(key)
    ) {
      settings[key] = value.map(() => value[0] as unknown);
    }
  }
  settings.filament_colour = (template.filament_colour as string[]).map(
    (fallback, index) => boxColors[index] ?? fallback,
  );
  // 색 조합마다 GUI가 계산하는 퍼지 양 대신, 템플릿에서 가장 큰 값을 모든 교체에 써서 색이 섞이지 않게 한다.
  const matrix = (template.flush_volumes_matrix as string[]).map(Number);
  const maxFlush = String(Math.max(...matrix));
  Object.assign(settings, process);
  for (const [key, value] of Object.entries(filament)) {
    settings[key] = Array.from({ length: filamentCount }, () => value);
  }
  settings.flush_volumes_matrix = matrix.map((_, i) =>
    Math.floor(i / filamentCount) === i % filamentCount ? '0' : maxFlush,
  );
  return settings;
}

/** 칠한 메시를 QIDI Studio가 읽는 3MF(zip)로 만든다. labels는 palette 인덱스, filaments[label]이 칠할 필라멘트 번호(1부터). */
export function buildPainted3mf(
  positions: Float32Array,
  indices: Uint32Array,
  labels: Uint8Array,
  filaments: number[],
  projectSettings: Record<string, unknown>,
): Buffer {
  const base = filaments[mostUsed(labels, filaments.length)];
  const codes = filaments.map((filament) =>
    filament === base ? '' : ` paint_color="${paintCode(filament)}"`,
  );
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    '<metadata name="Application">QIDIStudio-02.07.02.73</metadata><metadata name="QIDIStudio:3mfVersion">1</metadata>',
    '<resources><object id="1" type="model"><mesh><vertices>',
  ];
  for (let i = 0; i < positions.length; i += 3) {
    parts.push(
      `<vertex x="${positions[i].toFixed(4)}" y="${positions[i + 1].toFixed(4)}" z="${positions[i + 2].toFixed(4)}"/>`,
    );
  }
  parts.push('</vertices><triangles>');
  for (let t = 0; t < labels.length; t++) {
    parts.push(
      `<triangle v1="${indices[t * 3]}" v2="${indices[t * 3 + 1]}" v3="${indices[t * 3 + 2]}"${codes[labels[t]]}/>`,
    );
  }
  parts.push(
    '</triangles></mesh></object><object id="2" type="model"><components><component objectid="1"/></components></object></resources><build><item objectid="2"/></build></model>',
  );

  const modelSettings =
    '<?xml version="1.0" encoding="UTF-8"?><config><object id="2"><metadata key="name" value="model"/>' +
    `<metadata key="extruder" value="${base}"/><part id="1" subtype="normal_part"><metadata key="name" value="model"/>` +
    `<metadata key="extruder" value="${base}"/></part></object><plate><metadata key="plater_id" value="1"/>` +
    '<metadata key="locked" value="false"/><model_instance><metadata key="object_id" value="2"/>' +
    '<metadata key="instance_id" value="0"/><metadata key="identify_id" value="100"/></model_instance></plate></config>';

  return Buffer.from(
    zipSync(
      {
        '[Content_Types].xml': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
        ),
        '_rels/.rels': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
        ),
        '3D/3dmodel.model': strToU8(parts.join('')),
        'Metadata/model_settings.config': strToU8(modelSettings),
        'Metadata/project_settings.config': strToU8(
          JSON.stringify(projectSettings),
        ),
      },
      { level: 6 },
    ),
  );
}

function mostUsed(labels: Uint8Array, colorCount: number): number {
  const counts = new Uint32Array(colorCount);
  for (const label of labels) counts[label]++;
  let best = 0;
  for (let c = 1; c < colorCount; c++) if (counts[c] > counts[best]) best = c;
  return best;
}

/** "#RRGGBB" → [r, g, b] */
export function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.replace('#', '').slice(0, 6), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/**
 * 단색 G-code가 쓸 Box 칸을 바꾼다. 단색은 한 칸만 쓰므로 시작 칸(BOX_PRINT_START)과 첫 도구(T0)만 바꾸면 된다.
 */
export function useBoxSlot(gcode: string, slot: number): string {
  if (slot === 0) return gcode;
  const start = /^BOX_PRINT_START EXTRUDER=0\b/m;
  const tool = /^T0$/m;
  if (!start.test(gcode) || !tool.test(gcode)) {
    throw new Error('G-code에서 Box 칸 지정 명령을 찾지 못했습니다.');
  }
  return gcode
    .replace(start, `BOX_PRINT_START EXTRUDER=${slot}`)
    .replace(tool, `T${slot}`);
}

/** G-code의 "; total filament weight [g] : 457.39,269.90"(필라멘트별)을 합친 g. 없으면 null. */
export function filamentGrams(gcode: string): number | null {
  const match = /;\s*total filament weight \[g\]\s*:\s*([\d.,\s]+)/.exec(gcode);
  if (!match) return null;
  const grams = match[1]
    .split(',')
    .map(Number)
    .filter((value) => Number.isFinite(value));
  return grams.length ? grams.reduce((sum, value) => sum + value, 0) : null;
}

/** G-code 머리말의 "total estimated time: 1h 2m 3s"를 초로 바꾼다. 없으면 null. */
export function estimatedSeconds(gcodeHead: string): number | null {
  const match = /total estimated time:\s*((?:\d+[dhms]\s*)+)/.exec(gcodeHead);
  if (!match) return null;
  const unit = { d: 86400, h: 3600, m: 60, s: 1 } as const;
  let total = 0;
  for (const [, value, key] of match[1].matchAll(/(\d+)([dhms])/g)) {
    total += Number(value) * unit[key as keyof typeof unit];
  }
  return total;
}
