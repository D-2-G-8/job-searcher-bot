import type { LocationTag } from "./types.ts";

const REMOTE = /remote/i;
const PORTUGAL = /\b(portugal|lisbon|lisboa|porto)\b/i;
const USA =
  /\b(United States|USA|CA|NY|WA|DC|TX|MA|IL|CO|GA|DE|San Francisco|New York|Seattle|Washington|Austin|Boston)\b/;
const EUROPE_ONSITE =
  /\b(London|Dublin|Z(ü|u)rich|Munich|Berlin|Paris|Amsterdam|Madrid|Barcelona|Warsaw|UK|IE|CH|FR|NL|Germany|Ireland|Switzerland|France|Netherlands|Spain|Poland)\b/;

export function classifyLocation(location: string): LocationTag[] {
  const tags = new Set<LocationTag>();
  if (PORTUGAL.test(location)) tags.add("portugal");
  if (REMOTE.test(location)) tags.add("remote");
  if (USA.test(location)) tags.add("usa");
  if (EUROPE_ONSITE.test(location)) tags.add("europe-onsite");
  if (tags.size === 0) tags.add("other");
  return [...tags];
}
