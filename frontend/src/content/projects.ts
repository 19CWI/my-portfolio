import type { Project } from './types';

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
      'Infrastructure defined in AWS CDK; deployed through per-component GitHub Actions pipelines with OIDC.',
    ],
    technologies: ['React', 'Tailwind CSS', 'NestJS', 'AWS CDK', 'Turborepo'],
    links: [{ label: 'Source', href: 'https://github.com/19CWI/my-portfolio' }],
    images: [],
  },
  {
    id: 'poker-hand-classifier',
    name: "Texas Hold'em Hand Classifier",
    tagline: 'Attention-based deep learning model for poker hand ranks',
    description:
      "A Texas Hold'em hand-rank classifier built as the culminating project for Artificial Intelligence coursework at Queen's University.",
    highlights: [
      'Classifies hand ranks using an attention-based deep learning model.',
      'Data preprocessing and model architecture developed in Python and TensorFlow.',
    ],
    technologies: ['Python', 'TensorFlow'],
    links: [],
    images: [],
  },
  {
    id: 'trading-algorithm',
    name: 'Algorithmic Trading Strategy',
    tagline: 'Trading algorithm developed on QuantConnect',
    description:
      "A trading algorithm developed on QuantConnect as part of the Queen's Algorithmic Trading Club.",
    highlights: ["Built with the Queen's Algorithmic Trading Club on the QuantConnect platform."],
    technologies: ['QuantConnect'],
    links: [],
    images: [],
  },
];
