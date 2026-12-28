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
      { slot: 0, inserted: true, material: 'PLA', color: '#898F8B', tool: 0 },
      { slot: 1, inserted: false, material: 'PETG', color: '#FAFAFA', tool: 1 },
    ]);
  });

  it('프린터의 도구→칸 연결(value_tN)로 칸마다 출력할 도구 번호를 찾는다', () => {
    // 학교 프린터에서 실제로 본 연결: T2가 4번 칸(slot3), T3가 3번 칸(slot2)으로 간다.
    const box = {
      is_online: 1,
      filament_info: [0, 1, 2, 3].map((index) => ({
        index,
        filament_type: 'PLA',
        color_rgb_str: ['#000000'],
      })),
    };
    const variables = {
      value_t0: 'slot0',
      value_t1: 'slot1',
      value_t2: 'slot3',
      value_t3: 'slot2',
      color_slot2: ['898F8B'],
    };

    expect(boxSlotsFrom([box], variables).map(({ tool }) => tool)).toEqual([
      0, 1, 3, 2,
    ]);
    // 어느 도구도 가리키지 않는 칸은 출력할 수 없다.
    expect(
      boxSlotsFrom([box], { value_t0: 'slot0', value_t1: 'slot0' }).map(
        ({ tool }) => tool,
      ),
    ).toEqual([0, undefined, undefined, undefined]);
  });

  it('연결된 Box가 없으면 빈 배열', () => {
    expect(boxSlotsFrom([])).toEqual([]);
  });
});
