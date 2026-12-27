import { canonicalEmail } from './canonical-email';

describe('canonicalEmail', () => {
  it('Gmail의 점·+별칭·대소문자·googlemail을 같은 주소로 모은다', () => {
    for (const email of [
      'Piston.User@gmail.com',
      'pistonuser+1@gmail.com',
      ' p.i.s.t.o.n.u.s.e.r+abc@googlemail.com ',
    ]) {
      expect(canonicalEmail(email)).toBe('pistonuser@gmail.com');
    }
  });

  it('다른 도메인은 +별칭과 대소문자만 정리하고 점은 그대로 둔다', () => {
    expect(canonicalEmail('First.Last+x@School.kr')).toBe(
      'first.last@school.kr',
    );
  });
});
