/** Parse only an affirmative, direct score, never an arbitrary number or quote. */
export function parseNativeRating(raw:unknown) {
  if(typeof raw!=='string'||raw.length>240||/[\p{Cc}\p{Cf}`<>"“”「」]/u.test(raw))return null;
  const text=raw.normalize('NFKC').trim();
  if(/[?？]/u.test(text))return null;
  const hit=/^(?:(?:任务\s+)?([A-Za-z\d][A-Za-z\d_-]{0,79})(?:\s+第\s*([1-9]\d{0,3}|10000)\s*版)?\s*[:：]\s*)?(?:我(?:给(?:你|这次|这一版|这张卡)?|打|评)|给(?:你|这次|这一版|这张卡)|打分\s*[:：]?|打|评分\s*[:：])\s*(100|[1-9]?\d)\s*(?:\/\s*100\s*分?|分)(?:\s*[.!。！]|\s*[,，;；]\s*([^\d%]{1,100}))?$/u.exec(text);
  if(!hit||hit[4]&&/分|评分|如果|假如|不是|改成|改为|不要|不算|不同意|上次|上一|原来|预计/u.test(hit[4]))return null;
  return {score:Number(hit[3]),key:hit[1]??null,revision:hit[2]?Number(hit[2]):null};
}
