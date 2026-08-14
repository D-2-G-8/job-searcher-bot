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
  fetch(): Promise<RawJob[]>;
}
