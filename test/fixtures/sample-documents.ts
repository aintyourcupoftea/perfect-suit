import type { CoverLetterDocument, ResumeDocument } from '../../src/shared/documents.ts';

export const sampleResume: ResumeDocument = {
  kind: 'resume',
  header: {
    name: 'JORDAN A. REYES',
    headline: 'Senior Backend Engineer — Distributed Systems & Event-Driven Platforms',
    contact: ['Portland, OR', 'jordan.reyes@example.com', '(503) 555-0142', 'linkedin.com/in/jordanreyes-example', 'github.com/jreyes-example'],
  },
  sections: [
    {
      id: 'summary',
      type: 'paragraph',
      title: 'Summary',
      text: 'Backend engineer with 7+ years building payment and logistics systems in Python and Go. Led the move of a monolithic order service to nine Kafka-connected Go microservices at Cascade Freight, cutting p95 latency by 38%, and introduced the tracing and SLO alerting that halved incident resolution time.',
    },
    {
      id: 'skills',
      type: 'groups',
      title: 'Skills',
      groups: [
        { label: 'Languages', items: ['Go', 'Python', 'SQL', 'TypeScript'] },
        { label: 'Distributed systems', items: ['Kafka', 'Event-driven architecture', 'Outbox pattern', 'Microservices'] },
        { label: 'Cloud & delivery', items: ['AWS (ECS, Lambda, RDS, S3)', 'Docker', 'CloudFormation', 'GitHub Actions'] },
        { label: 'Data & observability', items: ['PostgreSQL', 'MySQL', 'Redis', 'OpenTelemetry', 'SLO-based alerting'] },
      ],
    },
    {
      id: 'experience',
      type: 'entries',
      title: 'Experience',
      entries: [
        {
          id: 'E1',
          heading: 'Senior Software Engineer',
          subheading: 'Cascade Freight Technologies',
          location: 'Portland, OR',
          dates: 'Mar 2021 – Present',
          bullets: [
            'Led a team of 4 engineers migrating the Django order-management monolith to 9 Go microservices over Kafka, reducing p95 API latency from 820ms to 510ms (38%).',
            'Designed an idempotent shipment-event ingestion pipeline handling ~2.3M events/day with exactly-once semantics via Kafka transactions and a PostgreSQL outbox.',
            'Rolled out OpenTelemetry tracing and SLO-based alerting across 14 services, cutting mean time to resolution for P1 incidents from 3.1 to 1.4 hours.',
            'Defined the carrier-integration API now used by 40+ trucking partners, working with product and operations stakeholders.',
            'Mentored 3 junior engineers; two were promoted within 18 months.',
          ],
        },
        {
          id: 'E2',
          heading: 'Software Engineer',
          subheading: 'Brightline Payments',
          location: 'Seattle, WA',
          dates: 'Jun 2018 – Feb 2021',
          bullets: [
            'Built and maintained Python (Flask) card-authorization services processing $120M in monthly volume.',
            'Implemented a fraud-rule evaluation engine that cut chargebacks by 22% in its first two quarters.',
            'Automated deployments to AWS ECS with CloudFormation and GitHub Actions, shortening releases from 2 days to 3 hours.',
          ],
        },
        {
          id: 'E3',
          heading: 'Software Developer (Contract)',
          subheading: 'Northwind Health Collective',
          location: 'Remote',
          dates: 'Jan 2017 – May 2018',
          bullets: ['Migrated 1.1M appointment records from MySQL to PostgreSQL with zero downtime.'],
        },
      ],
    },
    {
      id: 'projects',
      type: 'entries',
      title: 'Projects',
      entries: [
        {
          id: 'P1',
          heading: 'OpenRoute Optimizer',
          subheading: 'Open source · Maintainer',
          location: null,
          dates: null,
          bullets: ['Maintain a Go route-optimization library (1,200+ GitHub stars); implemented its constraint solver for delivery time windows.'],
        },
      ],
    },
    {
      id: 'education',
      type: 'entries',
      title: 'Education',
      entries: [{ id: 'D1', heading: 'B.S. Computer Science', subheading: 'Oregon State University', location: null, dates: '2012 – 2016', bullets: [] }],
    },
    { id: 'certifications', type: 'list', title: 'Certifications', items: ['AWS Certified Solutions Architect – Associate (2020)'] },
  ],
};

export const sampleCoverLetter: CoverLetterDocument = {
  kind: 'cover_letter',
  header: { name: 'JORDAN A. REYES', contact: ['Portland, OR', 'jordan.reyes@example.com', '(503) 555-0142'] },
  date: 'October 21, 2026',
  recipient: ['Hiring Team', 'Northstar Logistics'],
  salutation: 'Dear Hiring Team,',
  paragraphs: [
    'Your Senior Backend Engineer role centres on scaling event-driven shipment systems, which is the work I have done for the last four years at Cascade Freight Technologies.',
    'There I led four engineers in breaking a Django order monolith into nine Go services connected through Kafka. The migration cut p95 latency from 820ms to 510ms, and the idempotent ingestion pipeline I designed now handles about 2.3 million shipment events a day with exactly-once guarantees.',
    'Reliability has been as important as speed. After introducing OpenTelemetry tracing and SLO-based alerting across 14 services, our mean time to resolve P1 incidents fell from 3.1 to 1.4 hours — the kind of operational discipline your posting describes for on-call ownership.',
    'I would welcome the chance to discuss how that experience could help Northstar scale its carrier network.',
  ],
  closing: 'Sincerely,',
  signature: 'JORDAN A. REYES',
};
