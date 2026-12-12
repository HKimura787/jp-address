import { readFileSync } from "node:fs";
import { fixtureReadings } from "./fixture-readings.js";

type Name = [label: string, kana: string, roman: string];
type Area = [prefecture: Name, municipality: Name, towns: Name[]];
type Scope = { label: string; prefecture: string; towns: Name[] };

// Spacing, macrons and hyphens belong to the spelling of a reading. Numbers
// and separators in the address tail are deliberately handled separately.
function key(value: string): string {
  return value.normalize("NFKC").toUpperCase().replace(/[ぁ-ゖ]/gu,
    c => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/Ō/g, "O").replace(/Ū/g, "U").replace(/[\s'’‐‑–—-]+/gu, "");
}

function aliases([label, kana, roman]: Name): string[] {
  return [label, kana, roman].filter(Boolean).map(key).filter(Boolean);
}

function adminAliases(name: Name): string[] {
  const [, kana, roman] = name;
  const short = [kana.replace(/(?:ケン|シ|ク|ト|フ|マチ|チョウ|ムラ|ソン)$/u, ""),
    roman.toUpperCase().replace(/[ -](?:KEN|SHI|KU|TO|FU|MACHI|CHO|MURA|SON)$/u, "")];
  return [...new Set([...aliases(name), ...short.map(key).filter(Boolean)])];
}

function municipalities([label, kana, roman]: Name): Name[] {
  const names: Name[] = [[label, kana, roman]];
  // The source stores a city and its ward (or county and town) in a
  // single field. Only split where all three notations agree.
  const parts = /^(.+市)(.+区)$/u.exec(label) ?? /^(.+郡)(.+[町村])$/u.exec(label);
  if (!parts) return names;
  const county = parts[1].endsWith("郡");
  const spelling = (county ? /^(.+? GUN) (.+)$/u : /^(.+? SHI) (.+ KU)$/u).exec(roman.toUpperCase().replace(/-/g, " "));
  const reading = (county ? /^(.+?グン)(.+)$/u : /^(.+?シ)(.+ク)$/u).exec(kana);
  if (reading && spelling) {
    names.push([parts[1], reading[1], spelling[1]], [parts[2], reading[2], spelling[2]]);
  }
  return names;
}

class ReadingIndex {
  private readonly prefectures = new Map<string, Set<string>>();
  private readonly municipalities = new Map<string, Scope[]>();
  private readonly towns = new Map<string, string | null>();

  constructor(areas: Area[]) {
    for (const [pref, city, towns] of areas) {
      for (const alias of adminAliases(pref)) {
        if (!this.prefectures.has(alias)) this.prefectures.set(alias, new Set());
        this.prefectures.get(alias)!.add(pref[0]);
      }
      for (const name of municipalities(city)) {
        for (const alias of adminAliases(name)) {
          if (!this.municipalities.has(alias)) this.municipalities.set(alias, []);
          this.municipalities.get(alias)!.push({ label: name[0], prefecture: pref[0], towns });
        }
      }
      for (const town of towns) {
        for (const alias of aliases(town)) {
          const existing = this.towns.get(alias);
          this.towns.set(alias, existing === undefined || existing === town[0] ? town[0] : null);
        }
      }
    }
  }

  lookup(text: string): string | undefined {
    const matches = new Set<string>();
    // Keep town readings scoped to the supplied municipality. A homophone
    // with different kanji is not a unique spelling without this context.
    const checkCity = (prefix: string, rest: string) => {
      for (let i = 1; i <= rest.length; i++) {
        const scopes = this.municipalities.get(rest.slice(0, i));
        if (!scopes) continue;
        for (const scope of scopes) {
          if (prefix && prefix !== scope.prefecture) continue;
          const tail = rest.slice(i);
          const label = prefix + scope.label;
          if (!tail) matches.add(label);
          else for (const town of scope.towns) {
            if (aliases(town).includes(tail)) matches.add(label + town[0]);
          }
        }
      }
    };
    checkCity("", text);
    for (let i = 1; i <= text.length; i++) {
      for (const pref of this.prefectures.get(text.slice(0, i)) ?? []) {
        if (i === text.length) matches.add(pref);
        else checkCity(pref, text.slice(i));
      }
    }
    if (matches.size === 1) return [...matches][0];
    return matches.size ? undefined : this.towns.get(text) ?? undefined;
  }
}

function loadAreas(): Area[] {
  const path = process.env.JP_ADDRESS_READINGS;
  if (!path) return fixtureReadings;
  const { areas } = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(areas) || !areas.length) throw new Error("Invalid address reading dictionary: " + path);
  return areas;
}

let index: ReadingIndex | undefined;
let indexPath: string | undefined;

export function resolveReading(query: string): string {
  if (!/[A-Za-zＡ-Ｚａ-ｚぁ-ゖァ-ヶｦ-ﾟ]/u.test(query)) return query;
  const text = query.normalize("NFKC").trim();
  const tail = text.match(/(?:\d[\d丁目番地の号ー-]*|商店街振興組合|商店街|商店会|商工会|繁栄会|自治会館|町内会館|自治会|町内会|公民館|集会所)$/u)?.[0] ?? "";
  const head = text.slice(0, text.length - tail.length);
  // Do not rewrite native spellings that happen to contain a kana particle
  // (丸の内) unless a separate reading is present.
  if (/[一-龯]/u.test(head) && !/[A-Za-z]|[ぁ-ゖァ-ヶ]{2}/u.test(head)) return query;
  if (!index || indexPath !== process.env.JP_ADDRESS_READINGS) {
    index = new ReadingIndex(loadAreas());
    indexPath = process.env.JP_ADDRESS_READINGS;
  }
  const label = index.lookup(key(head));
  return label ? label + tail : query;
}
