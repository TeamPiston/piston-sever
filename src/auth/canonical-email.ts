/** 같은 사람의 다른 표기(대소문자, Gmail의 점·+별칭)를 하나로 모은다. 한도를 셀 때만 쓴다. */
export function canonicalEmail(email: string): string {
  const [local, domain = ''] = email.trim().toLowerCase().split('@');
  const base = local.split('+')[0];
  return domain === 'gmail.com' || domain === 'googlemail.com'
    ? `${base.replace(/\./g, '')}@gmail.com`
    : `${base}@${domain}`;
}
