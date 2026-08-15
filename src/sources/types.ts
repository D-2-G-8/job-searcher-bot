export interface RawJob {
  id: string;
  title: string;
  location: string;
  url: string;
  contentHtml: string;
  departments: string[];
  updatedAt: string;
}

export interface JobSource {
  id: string;
  company: string;
  /**
   * How many layers of HTML-entity escaping this source's `contentHtml`
   * carries, so `htmlToText` can strip tags before the outermost layer of
   * escaping is peeled off entities that merely look like tags (e.g.
   * "&lt;int&gt;" in a generic type). Greenhouse double-escapes (2); Ashby
   * escapes once (1).
   */
  escapeDepth: 1 | 2;
  fetch(): Promise<RawJob[]>;
}
