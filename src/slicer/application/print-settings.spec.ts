import { qidiSettings } from './print-settings';

describe('qidiSettings', () => {
  it('생략하면 아무것도 덮어쓰지 않는다', () => {
    expect(qidiSettings()).toEqual({ process: {}, filament: {} });
  });

  it('출력 설정을 QIDI Studio 키와 값 형식으로 바꾼다', () => {
    const { process, filament } = qidiSettings(true, {
      layerHeight: 0.12,
      infillDensity: 40,
      infillPattern: 'gyroid',
      wallLoops: 4,
      topLayers: 7,
      bottomLayers: 0,
      brim: 'none',
      ironing: true,
      nozzleTemp: 205,
      bedTemp: 60,
    });
    expect(process).toEqual({
      layer_height: '0.12',
      sparse_infill_density: '40%',
      sparse_infill_pattern: 'gyroid',
      wall_loops: '4',
      top_shell_layers: '7',
      bottom_shell_layers: '0',
      enable_support: '1',
      support_type: 'tree(auto)',
      brim_type: 'no_brim',
      ironing_type: 'top',
    });
    expect(filament).toMatchObject({
      nozzle_temperature: '205',
      nozzle_temperature_initial_layer: '205',
      textured_plate_temp: '60',
      textured_plate_temp_initial_layer: '60',
      cool_plate_temp: '60',
    });
  });

  it('서포트를 끄면 서포트 모양은 무시한다', () => {
    expect(qidiSettings(false, { supportType: 'normal' }).process).toEqual({});
  });
});
