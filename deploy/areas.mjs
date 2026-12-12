export function areas(raw) {
  const offsets = new Uint32Array(raw.reduce((n, v) => n + Number(v === 10), 0) + 1);
  let i = 0;
  for (let pos = 0; pos < raw.length; ) {
    const end = raw.indexOf(10, pos);
    if (end < 0) throw Error("truncated point areas");
    offsets[++i] = pos = end + 1;
  }
  return (lon, lat) => {
    let lo = 0,
      hi = i;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const [x, y, prefecture, area, town] = JSON.parse(raw.toString("utf8", offsets[mid], offsets[mid + 1]));
      if (x === lon && y === lat) {
        const [, city, ward] = area.match(/^(.+?市)(.+区)$/u) ?? ["", area, undefined];
        const [, oaza_cho, chome] = town.match(/^(.+?)([一二三四五六七八九十百〇０-９0-9]+丁目)$/u) ?? [
          "",
          town,
          undefined,
        ];
        return { prefecture, city, ward, oaza_cho, chome };
      }
      if (x < lon || (x === lon && y < lat)) lo = mid + 1;
      else hi = mid;
    }
  };
}
