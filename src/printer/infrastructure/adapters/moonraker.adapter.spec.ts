import { boxSlotsFrom } from './moonraker.adapter';

describe('boxSlotsFrom', () => {
  it('연결된 첫 Box의 칸별 장착 여부·재질·색을 돌려준다', () => {
    const offline = { is_online: 0, filament_info: [] };
    const box = {
      is_online: 1,
      box_inserted_0: 1,
      box_inserted_1: 0,
      filament_info: [
        { index: 0, filament_type: 'PLA', color_rgb_str: ['#898F8B'] },
        { index: 1, filament_type: 'PETG', color_rgb_str: ['#FAFAFA'] },
      ],
    };

    expect(boxSlotsFrom([offline, box])).toEqual([
      { slot: 0, inserted: true, material: 'PLA', color: '#898F8B' },
      { slot: 1, inserted: false, material: 'PETG', color: '#FAFAFA' },
    ]);
  });

  it('연결된 Box가 없으면 빈 배열', () => {
    expect(boxSlotsFrom([])).toEqual([]);
  });
});
