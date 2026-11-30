import type { Project } from './types';

// TODO(content): replace placeholders with real details.
export const projects: Project[] = [
  {
    id: 'portfolio',
    name: 'This Portfolio',
    tagline: 'React SPA on S3 + CloudFront with NestJS Lambda services',
    description:
      'A monorepo containing the frontend, serverless backend, and AWS CDK infrastructure for this site.',
    highlights: [
      'Private S3 bucket served exclusively through CloudFront with Origin Access Control.',
      'Contact form backed by a NestJS service on AWS Lambda with SES notifications.',
      'Infrastructure defined in AWS CDK and deployed via GitHub Actions with OIDC.',
    ],
    technologies: ['React', 'Tailwind CSS', 'NestJS', 'AWS CDK'],
    links: [{ label: 'Source', href: 'https://github.com/' }],
    images: [],
  },
];
