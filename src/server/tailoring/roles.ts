import type { JobDetails, NormalizedRequirement } from '../../shared/job.ts';

/**
 * Role families with their own screening vocabulary. A posting is placed in one from its title
 * (and, when the title is vague, its requirements), in code. Only a placed posting carries the
 * extra guidance below, so other roles pay nothing for it.
 */
export type RoleFamily = 'qa' | 'devops';

const QA_TITLE = /\b(?:QA|QC|SDET|tester|testers|testing|test (?:engineer|analyst|lead|manager|specialist|automation)|quality (?:assurance|engineer|analyst|control)|automation (?:engineer|tester))\b/i;
const DEVOPS_TITLE = /\b(?:dev\s?ops|devsecops|SRE|site reliability|platform engineer(?:ing)?|cloud (?:engineer|ops|operations|infrastructure|architect)|infrastructure engineer|build (?:and|&) release|release engineer|kubernetes (?:engineer|administrator))\b/i;

const QA_WORDS = /\b(?:test cases?|test plans?|regression|UAT|functional testing|manual testing|defects?|bug tracking|STLC|test management|TestRail|Selenium)\b/i;
const DEVOPS_WORDS = /\b(?:CI\/CD|Terraform|Kubernetes|Jenkins|Ansible|Docker|Helm|IaC|infrastructure as code|GitOps|Argo ?CD|Prometheus)\b/i;

export function roleFamily(job: Pick<JobDetails, 'title'>, requirements: Pick<NormalizedRequirement, 'text' | 'sourceQuote'>[] = []): RoleFamily | null {
  const title = job.title ?? '';
  // Security testing is its own trade, with its own screeners.
  if (/\b(?:penetration|pen[\s-]?test(?:er|ing)?|security test(?:er|ing)?|ethical hack)/i.test(title)) return null;
  // A data platform is data engineering, not infrastructure.
  if (/\bdata platform\b/i.test(title)) return null;
  if (QA_TITLE.test(title)) return 'qa';
  if (DEVOPS_TITLE.test(title)) return 'devops';
  // A vague title ("Engineer II"): go by what the requirements are mostly about, if clearly one or the other.
  const texts = requirements.map((r) => `${r.text} ${r.sourceQuote}`);
  const qa = texts.filter((t) => QA_WORDS.test(t)).length;
  const devops = texts.filter((t) => DEVOPS_WORDS.test(t)).length;
  if (qa >= 3 && qa >= devops * 2) return 'qa';
  if (devops >= 3 && devops >= qa * 2) return 'devops';
  return null;
}

/** What screeners for this family look for, as a short brief for the writer. Every number still comes only from the record. */
export function roleBrief(family: RoleFamily): string {
  if (family === 'qa') {
    return `ROLE FAMILY: testing and quality assurance
- Screeners for testing roles look for the kinds of testing done, named as the posting names them (functional, regression, smoke, sanity, integration, system, UAT, API, cross-browser, mobile), the artefacts produced (test plans, test cases, test scenarios, defect reports, traceability matrix), the tools in use (test management, defect tracking, API testing, automation), the testing process (STLC, Agile ceremonies, release sign-off) and the domain tested (banking, healthcare, e-commerce...).
- Write acronyms with their full form once ("User Acceptance Testing (UAT)"), since filters search for either.
- Lead each line with the testing outcome: defects found and prevented, coverage, releases signed off, time saved. The numbers that matter here, only where the record states them: test cases written or executed, defects logged, regression suite size, releases or sprints supported, modules or applications covered, automation coverage, cycle time saved.
- For a manual or functional testing role, put test design, execution and defect finding first; do not lead with automation the record does not show. Name SQL checks, API checks with Postman, or browser dev tools where the record has them, as they set strong manual testers apart.
- Name a testing certification the person holds in full, with its short form ("ISTQB Certified Tester Foundation Level (CTFL)"). Never suggest one they don't hold.`;
  }
  return `ROLE FAMILY: DevOps, platform and site reliability
- Screeners for these roles look for each layer by name: the cloud provider and its specific services (GKE, EKS, Cloud Run, IAM, VPC), CI/CD tools and what the pipelines did, the infrastructure-as-code tool, containers and orchestration, monitoring and alerting, scripting languages, and networking and security work where the record has it.
- Name the specific services the record names, not only the cloud ("GKE on Google Cloud" where the record says GKE, not just "GCP"), and write acronyms with their full form once ("Infrastructure as Code (IaC)", "Site Reliability Engineering (SRE)").
- Lead each line with the operational result. The numbers that matter here, only where the record states them: deployment frequency, build or release time cut, uptime or SLO met, incidents or MTTR reduced, cloud cost saved, number of services, clusters, environments, pipelines or repositories run.
- Show the scope honestly: what the person built or owned versus operated or supported, and in which environments (dev, staging, production).`;
}

/** The kind of number the blind screener should ask about for this family. */
export function numberHint(family: RoleFamily | null): string {
  if (family === 'qa') return 'This is a testing role: good number questions ask about test cases written or run, defects found, regression suite size, releases signed off, or applications covered.';
  if (family === 'devops') return 'This is a DevOps role: good number questions ask about deployment frequency, pipeline or release time, uptime, incidents or MTTR, cloud cost, or how many services, clusters or environments.';
  return '';
}
