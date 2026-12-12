import Database from "better-sqlite3";
import type { AddressRecord } from "@jp-address/contracts";
import {
  AddressSearchEngine, collectAdminNames, collectNumberedTownNames,
  normalizeText, removeAdministrativeSuffix
} from "@jp-address/core";

// FTS5 trigram needs three code points. Framing each character also
// indexes one-character town names and two-character suffix-free queries.
function framed(text: string): string {
  return "|" + Array.from(text).join("|") + "|";
}

export function searchText(record: AddressRecord): string {
  const fields = [record.prefecture, record.county, record.city, record.ward, record.oaza_cho,
    record.chome, record.koaza, record.other];
  return framed(fields.filter((value): value is string => Boolean(value)).map(normalizeText).join(""));
}

function matchExpression(terms: readonly string[]): string | undefined {
  if (!terms.length || terms.length > 250 || terms.some(term => term.includes("\0"))) return;
  // Partial and suffix-omitted matches count too. AND would discard valid
  // runners-up, changing confidence even when the first result stays put.
  const fragments = new Set(terms.map(term => {
    const stem = removeAdministrativeSuffix(term);
    return stem.length >= 2 ? stem : normalizeText(term);
  }));
  return "address : (" + [...fragments].map(value => '"' + framed(value).replaceAll('"', '""') + '"').join(" OR ") + ")";
}

export function sqliteEngine(path: string, decode: (row: Record<string, unknown>) => AddressRecord): AddressSearchEngine {
  const open = () => new Database(path, { readonly: true, fileMustExist: true });
  const db = open();
  const adminNames = new Set<string>();
  const numberedTownNames = new Set<string>();
  let indexed: boolean;
  let districts: AddressRecord[];
  try {
    indexed = db.pragma("user_version", { simple: true }) === 3;
    // Use the very same constraints as the in-memory matcher, including
    // variant glyphs and municipalities stored with a combined ward.
    districts = (db.prepare("SELECT DISTINCT prefecture, county, city, ward FROM addresses").all() as Record<string, unknown>[]).map(decode);
    if (indexed) {
      for (const row of db.prepare("SELECT kind, name FROM search_names").iterate() as Iterable<{kind: string; name: string}>) {
        (row.kind === "admin" ? adminNames : numberedTownNames).add(row.name);
      }
    } else {
      // Existing immutable generations lack normalized FTS and name sets.
      const rows = db.prepare("SELECT DISTINCT county, city, ward, oaza_cho, koaza FROM addresses").iterate();
      for (const row of rows as Iterable<AddressRecord>) {
        for (const name of collectAdminNames([row])) adminNames.add(name);
        for (const name of collectNumberedTownNames([row])) numberedTownNames.add(name);
      }
    }
  } finally { db.close(); }

  return new AddressSearchEngine([], {
    adminNames, numberedTownNames,
    *exact(address) {
      // The caller confirms equality against the complete record. Restrict
      // FTS to the normalized contiguous part (some rows embed separators).
      const prefix = address.split(/[0-9]/u)[0];
      yield* this.lookup([prefix || address]);
    },
    *lookup(terms, accepts) {
      const connection = open();
      try {
        if (accepts && terms.some(term => /[都道府県市郡区町村]$/u.test(term))) {
          const scope = districts.filter(accepts);
          if (scope.length < districts.length && scope.length <= 32) {
            const statement = connection.prepare("SELECT * FROM addresses WHERE prefecture=? AND city=? AND ward IS ? AND county IS ?");
            for (const area of scope) {
              for (const row of statement.iterate(area.prefecture, area.city, area.ward ?? null, area.county ?? null)) {
                yield decode(row as Record<string, unknown>);
              }
            }
            return;
          }
        }
        const expression = indexed && matchExpression(terms);
        const statement = expression
          ? connection.prepare("SELECT a.* FROM addresses_fts f JOIN addresses a ON a.id=f.id WHERE addresses_fts MATCH ?")
          : connection.prepare("SELECT * FROM addresses ORDER BY code, id");
        const rows = expression ? statement.iterate(expression) : statement.iterate();
        for (const row of rows) yield decode(row as Record<string, unknown>);
      } finally { connection.close(); }
    }
  });
}
