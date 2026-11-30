/** An image or document stored under the S3 `/assets/` prefix. `src` is relative to `/assets/`. */
export interface ImageAsset {
  src: string;
  alt: string;
  caption?: string;
}

export interface ExternalLink {
  label: string;
  href: string;
}

export interface SiteConfig {
  name: string;
  headline: string;
  location?: string;
  /** Path relative to `/assets/`. */
  resumePath: string;
  socials: ExternalLink[];
}

export interface SkillGroup {
  category: string;
  items: string[];
}

export interface EducationEntry {
  id: string;
  institution: string;
  credential: string;
  start: string;
  end: string;
  details?: string[];
}

export interface Profile {
  headshot: ImageAsset;
  summary: string[];
  skills: SkillGroup[];
  education: EducationEntry[];
  interests: string[];
}

export interface ExperienceEntry {
  /** Used as the section anchor: /experience#<id> */
  id: string;
  company: string;
  role: string;
  location?: string;
  start: string;
  /** Omit for a current role. */
  end?: string;
  summary?: string;
  contributions: string[];
  technologies: string[];
  images: ImageAsset[];
}

export interface Project {
  /** Used as the section anchor: /projects#<id> */
  id: string;
  name: string;
  tagline: string;
  description: string;
  highlights: string[];
  technologies: string[];
  links: ExternalLink[];
  images: ImageAsset[];
}

export interface NavSection {
  id: string;
  label: string;
}

export interface NavPage {
  path: string;
  label: string;
  sections: NavSection[];
}
