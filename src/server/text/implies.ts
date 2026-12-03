import { normalizeConceptKey } from './concepts.ts';
import { normalizeForMatch } from './match.ts';

/**
 * "X is a kind of Y": someone who has done X has done Y. Only that direction, and only one step.
 * Amazon EKS is Kubernetes, so EKS proves Kubernetes; Kubernetes does not prove EKS, and a sibling
 * is never proof (Jenkins is not Harness, ECS is not Kubernetes, CloudFormation is not Terraform).
 *
 * Screeners that match words miss these: a resume that says "EKS" fails a filter for "Kubernetes"
 * (vocabulary mismatch, the main source of false negatives in keyword screening). Naming the general
 * term next to the specific one is accurate, and lets the reader find what is already true.
 *
 * Keep entries strictly is-a. "Related", "often used with" and "similar to" do not belong here.
 */
const IS_A: Array<{ parents: string[]; children: string[] }> = [
  {
    parents: ['Kubernetes', 'container orchestration'],
    children: ['Amazon EKS', 'EKS', 'Elastic Kubernetes Service', 'GKE', 'Google Kubernetes Engine', 'AKS', 'Azure Kubernetes Service', 'OpenShift', 'k3s'],
  },
  { parents: ['container orchestration'], children: ['Kubernetes', 'Docker Swarm', 'Nomad'] },
  { parents: ['containers', 'containerization'], children: ['Docker', 'Podman', 'containerd'] },
  {
    parents: ['infrastructure as code', 'IaC'],
    children: ['Terraform', 'OpenTofu', 'CloudFormation', 'AWS CloudFormation', 'Pulumi', 'Bicep', 'AWS CDK', 'ARM templates'],
  },
  {
    parents: ['CI/CD', 'continuous integration', 'CI/CD pipelines'],
    children: ['GitHub Actions', 'Jenkins', 'GitLab CI', 'GitLab CI/CD', 'CircleCI', 'Travis CI', 'Azure Pipelines', 'Azure DevOps Pipelines', 'TeamCity', 'Bamboo', 'Harness', 'Buildkite'],
  },
  { parents: ['continuous delivery', 'continuous deployment', 'GitOps'], children: ['Argo CD', 'ArgoCD', 'Flux', 'FluxCD'] },
  { parents: ['configuration management'], children: ['Ansible', 'Chef', 'Puppet', 'SaltStack'] },
  {
    parents: ['SQL', 'relational databases', 'RDBMS'],
    children: ['PostgreSQL', 'MySQL', 'MariaDB', 'Microsoft SQL Server', 'SQL Server', 'MSSQL', 'Oracle Database', 'SQLite', 'Amazon Aurora', 'T-SQL', 'PL/SQL'],
  },
  { parents: ['NoSQL'], children: ['MongoDB', 'Cassandra', 'DynamoDB', 'Couchbase', 'Redis', 'Cosmos DB', 'HBase', 'Neo4j'] },
  { parents: ['message brokers', 'messaging', 'message queues'], children: ['Kafka', 'Apache Kafka', 'RabbitMQ', 'ActiveMQ', 'Amazon SQS', 'SQS', 'NATS', 'Apache Pulsar', 'Google Pub/Sub'] },
  { parents: ['event streaming'], children: ['Kafka', 'Apache Kafka', 'Amazon Kinesis', 'Kinesis', 'Apache Pulsar'] },
  {
    parents: ['monitoring', 'observability'],
    children: ['Prometheus', 'Grafana', 'Datadog', 'New Relic', 'Dynatrace', 'Splunk', 'OpenTelemetry', 'Amazon CloudWatch', 'CloudWatch', 'ELK', 'Elastic Stack', 'Zabbix', 'Nagios'],
  },
  { parents: ['cloud', 'cloud platforms', 'public cloud'], children: ['AWS', 'Amazon Web Services', 'Google Cloud', 'GCP', 'Azure', 'Microsoft Azure', 'Oracle Cloud', 'OCI'] },
  { parents: ['serverless'], children: ['AWS Lambda', 'Lambda', 'Azure Functions', 'Google Cloud Functions', 'Cloud Functions', 'Cloud Run'] },
  { parents: ['data warehouse', 'data warehousing'], children: ['Snowflake', 'BigQuery', 'Amazon Redshift', 'Redshift', 'Azure Synapse'] },
  { parents: ['version control', 'source control'], children: ['Git', 'Subversion', 'SVN', 'Mercurial'] },
  { parents: ['Git'], children: ['GitHub', 'GitLab', 'Bitbucket'] },
  { parents: ['Linux'], children: ['Ubuntu', 'RHEL', 'Red Hat Enterprise Linux', 'CentOS', 'Debian', 'Fedora', 'Amazon Linux', 'Rocky Linux', 'AlmaLinux'] },
  { parents: ['unit testing', 'automated testing', 'test automation'], children: ['pytest', 'JUnit', 'Jest', 'Mocha', 'NUnit', 'xUnit', 'RSpec', 'TestNG', 'Vitest'] },
  { parents: ['end-to-end testing', 'automated testing', 'test automation'], children: ['Selenium', 'Cypress', 'Playwright'] },
  { parents: ['Agile'], children: ['Scrum', 'Kanban', 'SAFe'] },

  // Testing and quality assurance.
  {
    parents: ['test management', 'test management tools'],
    children: ['TestRail', 'Zephyr', 'Zephyr Scale', 'Xray', 'qTest', 'PractiTest', 'TestLink', 'HP ALM', 'Micro Focus ALM', 'ALM Quality Center', 'Quality Center', 'Azure Test Plans', 'TestMo'],
  },
  { parents: ['defect tracking', 'bug tracking'], children: ['Bugzilla', 'MantisBT', 'Mantis Bug Tracker'] },
  { parents: ['issue tracking'], children: ['Jira', 'Azure Boards', 'YouTrack', 'Bugzilla', 'MantisBT', 'Linear'] },
  { parents: ['API testing'], children: ['Postman', 'SoapUI', 'ReadyAPI', 'REST Assured', 'Karate'] },
  { parents: ['performance testing', 'load testing'], children: ['JMeter', 'Apache JMeter', 'LoadRunner', 'Gatling', 'k6', 'Locust', 'NeoLoad', 'BlazeMeter'] },
  { parents: ['mobile testing', 'mobile test automation'], children: ['Appium', 'Espresso', 'XCUITest'] },
  { parents: ['BDD', 'behavior-driven development'], children: ['Cucumber', 'SpecFlow', 'Behave', 'Gherkin'] },
  {
    parents: ['test automation', 'automated testing', 'automation testing'],
    children: ['Selenium', 'Selenium WebDriver', 'WebdriverIO', 'Cypress', 'Playwright', 'Appium', 'Katalon Studio', 'TestComplete', 'UFT', 'QTP', 'Robot Framework', 'Tricentis Tosca', 'Tosca'],
  },
  { parents: ['security testing'], children: ['OWASP ZAP', 'Burp Suite'] },
  { parents: ['cross-browser testing'], children: ['BrowserStack', 'Sauce Labs', 'LambdaTest'] },

  // DevOps and platform.
  { parents: ['secrets management'], children: ['HashiCorp Vault', 'Vault', 'AWS Secrets Manager', 'Azure Key Vault', 'Google Secret Manager'] },
  { parents: ['artifact management', 'artifact repository'], children: ['JFrog Artifactory', 'Artifactory', 'Nexus', 'Sonatype Nexus', 'Nexus Repository'] },
  { parents: ['service mesh'], children: ['Istio', 'Linkerd', 'Consul Connect'] },
  { parents: ['logging', 'log management'], children: ['ELK', 'Elastic Stack', 'Splunk', 'Grafana Loki', 'Loki', 'Fluentd', 'Fluent Bit', 'Graylog', 'Cloud Logging'] },
  { parents: ['incident management'], children: ['PagerDuty', 'Opsgenie', 'incident.io'] },
  { parents: ['static code analysis', 'code quality'], children: ['SonarQube', 'SonarCloud'] },
  { parents: ['build tools', 'build automation'], children: ['Maven', 'Gradle', 'Bazel', 'MSBuild'] },
  { parents: ['shell scripting', 'scripting'], children: ['Bash', 'PowerShell', 'Shell scripting', 'Zsh'] },
  { parents: ['container registry'], children: ['Amazon ECR', 'ECR', 'Google Artifact Registry', 'Artifact Registry', 'Azure Container Registry', 'Docker Hub', 'Harbor'] },
  {
    parents: ['cloud networking'],
    children: ['VPC', 'Shared VPC', 'Cloud NAT', 'Cloud Load Balancing', 'AWS Transit Gateway', 'Transit Gateway', 'Azure VNet', 'VNet', 'Cloud Interconnect', 'Direct Connect', 'Route 53', 'Cloud DNS'],
  },
  { parents: ['identity and access management', 'IAM'], children: ['AWS IAM', 'Google Cloud IAM', 'Cloud IAM', 'Azure Active Directory', 'Microsoft Entra ID', 'Okta'] },
  { parents: ['Helm', 'Kubernetes package management'], children: ['Helm charts'] },
];

const index = new Map<string, Set<string>>();
for (const { parents, children } of IS_A) {
  for (const p of parents) {
    const key = normalizeConceptKey(p);
    const set = index.get(key) ?? new Set<string>();
    for (const c of children) set.add(c);
    index.set(key, set);
  }
}

/** The specific tools or kinds that, if a person has them, mean they have `general`. Empty when none. */
export function kindsOf(general: string): string[] {
  return [...(index.get(normalizeConceptKey(general)) ?? [])];
}

/**
 * Tool names that are also everyday English words. A sentence can start with "Harness" or "Flux"
 * and mean nothing about the tool, so these count only when the person lists them as skills.
 */
const EVERYDAY = new Set(
  ['Harness', 'Chef', 'Puppet', 'Flux', 'Nomad', 'Bamboo', 'Lambda', 'Mercurial', 'Jest', 'Mocha', 'Cypress', 'Playwright', 'Kanban', 'Scrum', 'Kinesis', 'NATS', 'Git', 'Linux', 'Vault', 'Nexus', 'Behave', 'Karate', 'Locust', 'Espresso', 'Linear', 'Harbor', 'Loki', 'Zephyr', 'Xray', 'Mantis', 'Tosca', 'Okta', 'Helm'].map((w) => w.toLowerCase()),
);

export function isEverydayWord(name: string): boolean {
  return EVERYDAY.has(name.trim().toLowerCase());
}

/**
 * Acronyms these postings lean on, with their full forms. A filter that looks for "UAT" does not
 * find "user acceptance testing", and the other way round, so a resume names both once.
 */
const PAIRS: Array<[string, string]> = [
  ['UAT', 'User Acceptance Testing'],
  ['SIT', 'System Integration Testing'],
  ['STLC', 'Software Testing Life Cycle'],
  ['SDLC', 'Software Development Life Cycle'],
  ['RTM', 'Requirements Traceability Matrix'],
  ['BDD', 'Behavior-Driven Development'],
  ['TDD', 'Test-Driven Development'],
  ['QA', 'Quality Assurance'],
  ['ISTQB', 'International Software Testing Qualifications Board'],
  ['CTFL', 'Certified Tester Foundation Level'],
  ['SRE', 'Site Reliability Engineering'],
  ['IaC', 'Infrastructure as Code'],
  ['IAM', 'Identity and Access Management'],
  ['VPC', 'Virtual Private Cloud'],
  ['SLO', 'Service Level Objective'],
  ['SLA', 'Service Level Agreement'],
  ['MTTR', 'Mean Time to Recovery'],
  ['CKA', 'Certified Kubernetes Administrator'],
  ['CKAD', 'Certified Kubernetes Application Developer'],
  ['GKE', 'Google Kubernetes Engine'],
  ['EKS', 'Elastic Kubernetes Service'],
  ['AKS', 'Azure Kubernetes Service'],
  ['GCP', 'Google Cloud Platform'],
  ['AWS', 'Amazon Web Services'],
];

// Keyed on the words as written: concept keys deliberately merge the two forms ("IaC" and "infrastructure as code" are one key).
const partners = new Map<string, string>();
for (const [short, full] of PAIRS) {
  partners.set(normalizeForMatch(short), full);
  partners.set(normalizeForMatch(full), short);
}

/** The other way of writing a term ("UAT" for "User Acceptance Testing", and back). Null when it has none here. */
export function partnerOf(term: string): string | null {
  return partners.get(normalizeForMatch(term)) ?? null;
}

/** Whether a term is the short form of a pair. */
export function isShortForm(term: string): boolean {
  return PAIRS.some(([short]) => normalizeForMatch(short) === normalizeForMatch(term));
}
