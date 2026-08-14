export interface Cluster {
  name: string;
  keywords: string[];
}

export interface KeywordInventory {
  clusters: Cluster[];
  /** Every keyword across every cluster, de-duplicated, in file order. */
  all: string[];
  /** Alias (as written in the file) -> the keyword it credits. */
  aliases: Map<string, string>;
  /** Canonical form of every keyword AND every alias -> the keyword it credits. */
  canonicalIndex: Map<string, string>;
}
