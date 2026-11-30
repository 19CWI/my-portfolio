import type { Profile } from './types';

// TODO(content): replace placeholders with real details.
export const profile: Profile = {
  headshot: { src: 'images/headshot.jpg', alt: 'Headshot of Your Name' },
  summary: [
    'A short professional summary goes here: who you are, what you build, and what you care about.',
    'A second paragraph can cover what you are looking for next.',
  ],
  skills: [
    { category: 'Languages', items: ['TypeScript', 'JavaScript', 'Python', 'SQL'] },
    { category: 'Frontend', items: ['React', 'Tailwind CSS', 'Vite'] },
    { category: 'Backend', items: ['Node.js', 'NestJS', 'REST APIs'] },
    {
      category: 'Cloud & DevOps',
      items: ['AWS Lambda', 'S3', 'CloudFront', 'AWS CDK', 'GitHub Actions'],
    },
  ],
  education: [
    {
      id: 'university',
      institution: 'University Name',
      credential: 'B.S. Computer Science',
      start: '2014',
      end: '2018',
      details: ['Relevant coursework, honors, or activities.'],
    },
  ],
};
