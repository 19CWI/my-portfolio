import { experience } from './experience';
import { profile } from './profile';
import { projects } from './projects';
import { site } from './site';

export interface PageSeo {
  /** Page title; rendered as "<title> | <site name>". */
  title: string;
  /** Meta / Open Graph / Twitter description (aim for ≤ 160 characters). */
  description: string;
}

/** Joins items as "A, B and C". */
function list(items: string[]): string {
  return items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Ends text with exactly one period (company names may already end in one, e.g. "Inc."). */
function sentence(text: string): string {
  return text.endsWith('.') ? text : `${text}.`;
}

/** Shortens text to at most `max` characters at a word boundary (search snippets cut ~160). */
export function truncate(text: string, max = 160): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s,.;:]+$/, '')}…`;
}

const where = site.location ? ` in ${site.location}` : '';

/**
 * Per-page search/social metadata, derived from the page content. Keys are route paths and must
 * match `content/pages.ts`. Never put contact details (email, phone) here.
 */
export const pageSeo = {
  '/about': {
    title: 'About',
    description: truncate(
      `About ${site.name}${site.location ? `, based in ${site.location}` : ''}: ${profile.summary[0]}`,
    ),
  },
  '/experience': {
    title: 'Experience',
    description: truncate(
      `Work experience of ${site.name}, ${site.headline.toLowerCase()}, at ${sentence(list(experience.map((e) => e.company)))}`,
    ),
  },
  '/projects': {
    title: 'Projects',
    description: truncate(
      `Personal projects by ${site.name}: ${sentence(list(projects.map((p) => p.name)))}`,
    ),
  },
  '/contact': {
    title: 'Contact',
    description: truncate(
      `Get in touch with ${site.name}, ${site.headline.toLowerCase()}${where}, about roles, projects or collaboration.`,
    ),
  },
} satisfies Record<string, PageSeo>;
