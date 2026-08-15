export interface Cluster {
  name: string;
  keywords: string[];
}

export interface KeywordInventory {
  clusters: Cluster[];
  /** Every keyword across every cluster, de-duplicated, in file order. */
  all: string[];
  /**
   * Canonical form of every keyword AND every alias -> the keyword it credits.
   * This is the only lookup structure matching reads from; there is no
   * separate alias -> keyword map, because nothing in the pipeline needs one
   * keyed on the alias's original spelling.
   */
  canonicalIndex: Map<string, string>;
}
