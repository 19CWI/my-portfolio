import type { Profile } from './types';

export const profile: Profile = {
  headshot: {
    src: 'images/headshot.jpg',
    alt: 'Christopher Iwamoto in a navy suit and striped tie, outdoors in front of a brick building',
  },
  summary: [
    'Full-stack developer with proven team-building skills and 4+ years of experience across full-time and internship roles, building scalable web applications, backend services, cloud infrastructure, and developer tooling in agile startup environments.',
    'Experienced in system design, CI/CD, and AI-assisted development workflows, with a track record of delivering solutions that reduced memory usage in developer environments by ~50% and pipeline runtimes by as much as 30%. Passionate about deep learning.',
    'Open to remote, hybrid, or in-person working arrangements in and around Hamilton and the GTA.',
  ],
  skills: [
    {
      category: 'Languages',
      items: [
        'JavaScript / TypeScript',
        'PHP',
        'SQL',
        'HTML',
        'CSS',
        'Python',
        'Java',
        'Dart',
        'Bash',
      ],
    },
    {
      category: 'Frameworks',
      items: [
        'Node.js',
        'NestJS',
        'Next.js',
        'Prisma',
        'Angular',
        'Vue',
        'Flutter',
        'React',
        'React Native',
        'Tailwind',
        'Jest',
        'Laravel',
        'PHPUnit',
        'TensorFlow',
      ],
    },
    {
      category: 'Tools',
      items: ['Git', 'GitHub Actions', 'Docker', 'Claude Code', 'Codex', 'Copilot'],
    },
    {
      category: 'AWS',
      items: [
        'Lambda',
        'EC2',
        'VPC',
        'SQS',
        'S3',
        'RDS',
        'SES',
        'CloudFront',
        'CloudFormation',
        'Cognito',
      ],
    },
    {
      category: 'AI',
      items: [
        'Prompt Engineering',
        'Model Orchestration',
        'Agentic Workflow Design',
        'Token Optimization',
      ],
    },
    {
      category: 'Practices',
      items: ['CI/CD', 'Agile', 'System Design', 'OOP', 'Dependency Injection'],
    },
  ],
  education: [
    {
      id: 'queens-university',
      institution: "Queen's University",
      credential: 'Bachelor of Computing (with distinction)',
      start: '2019',
      end: '2024',
      details: [
        'Relevant coursework: Algorithms, Data Structures, Data Analytics, Neural & Genetic Cognitive Models, Game Design, Artificial Intelligence, Operating Systems, Database Management Systems, Graphics.',
        'Earned the highest grade in the class in CISC 353 – Artificial Intelligence (97.65%).',
        "Created a Texas Hold'em hand-rank classifier using an attention-based deep learning model for the culminating project, with data preprocessing and model architecture developed in Python and TensorFlow.",
        'Developed a trading algorithm on QuantConnect as part of the Algorithmic Trading Club.',
      ],
    },
  ],
  interests: ['Bouldering', 'Poker', 'Softball', 'Board Games'],
};
