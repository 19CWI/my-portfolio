import type { ExperienceEntry } from './types';

// TODO(content): replace placeholders with real details. Order: most recent first.
export const experience: ExperienceEntry[] = [
  {
    id: 'company-a',
    company: 'Company A',
    role: 'Senior Software Engineer',
    location: 'Remote',
    start: '2022',
    summary: 'One-line description of the team and product.',
    contributions: [
      'Led the design and delivery of a feature that improved a key metric by N%.',
      'Built and maintained services handling X requests per day.',
      'Mentored engineers and drove adoption of testing best practices.',
    ],
    technologies: ['TypeScript', 'React', 'AWS'],
    images: [
      {
        src: 'images/experience/company-a/1.jpg',
        alt: 'Screenshot of project one',
        caption: 'Project one',
      },
      {
        src: 'images/experience/company-a/2.jpg',
        alt: 'Screenshot of project two',
        caption: 'Project two',
      },
    ],
  },
  {
    id: 'company-b',
    company: 'Company B',
    role: 'Software Engineer',
    location: 'City, ST',
    start: '2018',
    end: '2022',
    contributions: [
      'Shipped a customer-facing feature used by N users.',
      'Reduced build times by N% by reworking the CI pipeline.',
    ],
    technologies: ['JavaScript', 'Node.js', 'PostgreSQL'],
    images: [],
  },
];
