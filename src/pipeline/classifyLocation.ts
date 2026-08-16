import type { LocationTag } from "./types.ts";

const REMOTE = /remote/i;
const PORTUGAL = /\b(portugal|lisbon|lisboa|porto)\b/i;
const USA =
  /\b(United States|USA|CA|NY|WA|DC|TX|MA|IL|CO|GA|DE|HI|VA|San Francisco|New York|Seattle|Washington|Austin|Boston|Chicago|Dallas|Mountain View|Palo Alto|Honolulu|Fremont Street)\b/;
const EUROPE_ONSITE =
  /\b(London|Dublin|Z(ü|u)rich|Munich|Berlin|Paris|Amsterdam|Madrid|Barcelona|Warsaw|UK|IE|CH|FR|NL|Germany|Ireland|Switzerland|France|Netherlands|Spain|Poland|United Kingdom|England|Belgium|Denmark|Sweden|Stockholm|Norway|Finland|Iceland|Italy|Milan|Luxembourg|Belgrade|Serbia|Marseille|Budapest|Hungary|Southern Europe)\b/;
// Case sensitivity here is load-bearing, not an oversight: adding an `i` flag
// would make the two-letter codes (DE, CH, ...) match lowercase substrings of
// ordinary words, e.g. `\bDE\b` case-insensitively matching "de" in "Rio de Janeiro".
//
// For the same reason, the twenty-board additions below (Task 20) are country
// and city *names*, not more two-letter codes. `IT` for Italy would collide
// with the ordinary word "IT" (as in "IT Operations"); `IN` for India, `NO`
// for Norway, `SE` for Sweden, `DK` for Denmark, `BE` for Belgium all collide
// with common English words case-insensitively and with US state codes
// case-sensitively. `HI` (Hawaii) and `VA` (Virginia) are added as codes
// because, like the existing US state codes, they are safe in a
// case-sensitive match and verified against the live corpus not to collide.

export function classifyLocation(location: string): LocationTag[] {
  const tags = new Set<LocationTag>();
  if (PORTUGAL.test(location)) tags.add("portugal");
  if (REMOTE.test(location)) tags.add("remote");
  if (USA.test(location)) tags.add("usa");
  if (EUROPE_ONSITE.test(location)) tags.add("europe-onsite");
  if (tags.size === 0) tags.add("other");
  return [...tags];
}
