import { experience } from './experience';
import { projects } from './projects';
import type { NavPage } from './types';

/**
 * Top-level pages and their section anchors. Drives the sticky navigation.
 * Section ids must match the `id` passed to each page's <SectionContainer>.
 */
export const pages: NavPage[] = [
  {
    path: '/about',
    label: 'About',
    sections: [
      { id: 'summary', label: 'Summary' },
      { id: 'skills', label: 'Skills' },
      { id: 'education', label: 'Education' },
      { id: 'interests', label: 'Interests' },
    ],
  },
  {
    path: '/experience',
    label: 'Experience',
    sections: experience.map((e) => ({ id: e.id, label: e.company })),
  },
  {
    path: '/projects',
    label: 'Projects',
    sections: projects.map((p) => ({ id: p.id, label: p.name })),
  },
  {
    path: '/contact',
    label: 'Contact',
    sections: [],
  },
];
