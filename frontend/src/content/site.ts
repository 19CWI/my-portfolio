import type { SiteConfig } from './types';

export const site: SiteConfig = {
  name: 'Christopher Iwamoto',
  headline: 'Full-Stack Developer',
  location: 'Hamilton, ON',
  resumePath: 'resume.pdf',
  shareImage: {
    src: 'images/share.jpg',
    alt: 'Christopher Iwamoto, Full-Stack Developer',
    width: 1200,
    height: 630,
  },
  socials: [
    // TODO(content): add GitHub profile link
    { label: 'LinkedIn', href: 'https://www.linkedin.com/in/christopher-iwamoto' },
  ],
};
