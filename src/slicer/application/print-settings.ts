/** QIDI Studio에서 확인한 채움 패턴. 모르는 값은 CLI가 조용히 cubic으로 바꾸므로 이 목록으로 막는다. */
export const INFILL_PATTERNS = [
  'grid',
  'gyroid',
  'honeycomb',
  'cubic',
  'triangles',
  'line',
  'zig-zag',
  'lightning',
  'adaptivecubic',
  'tri-hexagon',
  'concentric',
  '3dhoneycomb',
] as const;

const BRIM_TYPES = {
  auto: 'auto_brim',
  none: 'no_brim',
  outer: 'outer_only',
} as const;

const PLATE_TEMP_KEYS = ['cool', 'eng', 'hot', 'supertack', 'textured'].flatMap(
  (plate) => [`${plate}_plate_temp`, `${plate}_plate_temp_initial_layer`],
);

/** 사용자가 고르는 출력 설정. 생략한 값은 QIDI 공식 설정(0.20mm Standard, Generic PLA)을 따른다. */
export interface PrintSettings {
  /** 층 높이(mm) */
  layerHeight?: number;
  /** 채움 밀도(%) */
  infillDensity?: number;
  infillPattern?: (typeof INFILL_PATTERNS)[number];
  /** 벽 개수 */
  wallLoops?: number;
  /** 윗면·바닥면 층 수 */
  topLayers?: number;
  bottomLayers?: number;
  /** 서포트를 켰을 때 모양. 생략하면 tree */
  supportType?: 'tree' | 'normal';
  brim?: keyof typeof BRIM_TYPES;
  /** 윗면 다림질 */
  ironing?: boolean;
  /** 노즐·베드 온도(°C). 첫 층에도 같은 값을 쓴다. */
  nozzleTemp?: number;
  bedTemp?: number;
  /** 컬러 출력: 탁한 색도 같은 계열의 Box 색으로 칠한다(QIDI 설정이 아니라 칠하기에 쓴다). */
  vividColors?: boolean;
}

/**
 * 출력 설정을 QIDI Studio 설정 키로 바꾼다.
 * process는 공정 설정, filament는 필라멘트 설정(필라멘트마다 같은 값)이다.
 */
export function qidiSettings(
  support = false,
  settings: PrintSettings = {},
): { process: Record<string, string>; filament: Record<string, string> } {
  const process: Record<string, string> = {};
  const filament: Record<string, string> = {};
  const s = settings;
  if (s.layerHeight !== undefined) process.layer_height = String(s.layerHeight);
  if (s.infillDensity !== undefined) {
    process.sparse_infill_density = `${s.infillDensity}%`;
  }
  if (s.infillPattern) process.sparse_infill_pattern = s.infillPattern;
  if (s.wallLoops !== undefined) process.wall_loops = String(s.wallLoops);
  if (s.topLayers !== undefined) process.top_shell_layers = String(s.topLayers);
  if (s.bottomLayers !== undefined) {
    process.bottom_shell_layers = String(s.bottomLayers);
  }
  if (support) {
    process.enable_support = '1';
    process.support_type = `${s.supportType ?? 'tree'}(auto)`;
  }
  if (s.brim) process.brim_type = BRIM_TYPES[s.brim];
  if (s.ironing !== undefined) {
    process.ironing_type = s.ironing ? 'top' : 'no ironing';
  }
  if (s.nozzleTemp !== undefined) {
    filament.nozzle_temperature = String(s.nozzleTemp);
    filament.nozzle_temperature_initial_layer = String(s.nozzleTemp);
  }
  // 판 종류는 env(QIDI_BED_TYPE)로 바뀔 수 있어 모든 판의 온도를 같이 바꾼다.
  if (s.bedTemp !== undefined) {
    for (const key of PLATE_TEMP_KEYS) filament[key] = String(s.bedTemp);
  }
  return { process, filament };
}
