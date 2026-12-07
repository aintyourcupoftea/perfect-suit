import { describe, expect, it } from 'vitest';
import { companyKey, folderSegment, normalizedJobUrl, postingIdFromText, postingIdentity, roleFolderName, samePosting } from '../../src/server/applications/folders.ts';
import { expandFolder, revealCommand } from '../../src/server/applications/suit-folders.ts';
import { downloadName } from '../../src/server/documents/format.ts';
import { postingIdFromUrl } from '../../src/server/jobs/retrieval/adapters.ts';
import { sampleResume } from '../fixtures/sample-documents.ts';

describe('folder names from job postings', () => {
  it('strips what no file system allows and keeps the rest readable', () => {
    expect(folderSegment('Acme: R&D / Platform*', 'x')).toBe('Acme R&D Platform');
    expect(folderSegment('../../etc', 'x')).toBe('etc');
    expect(folderSegment('..', 'Fallback')).toBe('Fallback');
    expect(folderSegment('Deutsche Börse', 'x')).toBe('Deutsche Börse');
    expect(folderSegment('Trailing dots...  ', 'x')).toBe('Trailing dots');
    expect(folderSegment('line\nbreak\u0000here', 'x')).toBe('line break here');
    expect(folderSegment('CON', 'x')).toBe('CON (company)');
    expect(folderSegment('DevOps Engineer (f/m/d)', 'x')).toBe('DevOps Engineer (f-m-d)');
    expect(folderSegment('Sabre (listed as "4026 Sabre" )', 'x')).toBe('Sabre (listed as 4026 Sabre)');
    expect(folderSegment(null, 'Company not named')).toBe('Company not named');
    expect(Buffer.byteLength(folderSegment('é'.repeat(300), 'x'))).toBeLessThanOrEqual(120);
  });

  it('gives one company one key however the posting spells it', () => {
    expect(companyKey('Deutsche Börse AG')).toBe(companyKey('Deutsche Boerse'));
    expect(companyKey('deutsche-börse')).toBe('deutscheboerse');
    expect(companyKey('Globant Inc.')).toBe(companyKey('globant'));
    expect(companyKey('The Acme Company Pvt Ltd')).toBe('acme');
    expect(companyKey('Sabre (listed as 4026 Sabre Travel)')).toBe('sabre');
    expect(companyKey('Symbol Technologies')).not.toBe(companyKey('Zebra Technologies'));
  });

  it('names a role folder by title, place and job ID, or the date when there is no ID', () => {
    const base = { title: 'DevOps Engineer', workArrangement: 'onsite', createdAt: '2026-12-04T10:00:00.000Z' };
    expect(roleFolderName({ ...base, location: 'Pune, Maharashtra, India', postingId: '4458213' })).toBe('DevOps Engineer - Pune (Job 4458213)');
    expect(roleFolderName({ ...base, location: null, workArrangement: 'remote', postingId: null })).toBe('DevOps Engineer - Remote (2026-12-04)');
    expect(roleFolderName({ ...base, location: null, postingId: null })).toBe('DevOps Engineer (2026-12-04)');
    expect(roleFolderName({ ...base, location: 'India (Pune, Hyderabad)', postingId: null })).toBe('DevOps Engineer - India (2026-12-04)');
    expect(roleFolderName({ ...base, title: 'Engineer, London', location: 'London', postingId: null })).toBe('Engineer, London (2026-12-04)');
    expect(roleFolderName({ ...base, title: 'x'.repeat(200), location: 'Pune', postingId: 'R-1' })).toMatch(/- Pune \(Job R-1\)$/);
  });
});

describe('file names', () => {
  it('spells umlauts the German way, so one company never gets two spellings', () => {
    expect(downloadName(sampleResume, 'Deutsche Börse', 'pdf')).toBe('Jordan-A-Reyes-Resume-Deutsche-Boerse.pdf');
    expect(downloadName(sampleResume, 'Société Générale', 'pdf')).toBe('Jordan-A-Reyes-Resume-Societe-Generale.pdf');
  });
});

describe('job IDs', () => {
  it('reads the ID a posting states, and only one with a digit in it', () => {
    expect(postingIdFromText('About the role\nJob ID: 4458213\nWe are…')).toBe('4458213');
    expect(postingIdFromText('Req #R-104522 · Bengaluru')).toBe('R-104522');
    expect(postingIdFromText('Requisition Number: JR0098')).toBe('JR0098');
    expect(postingIdFromText('Job ID 77812')).toBe('77812');
    expect(postingIdFromText('Job Type: Full-time\nPosting date: 2026-01-05\nPosition: Senior Engineer')).toBeNull();
  });

  it('reads the job board’s ID from the link', () => {
    expect(postingIdFromUrl('https://boards.greenhouse.io/acme/jobs/4458213')).toBe('4458213');
    expect(postingIdFromUrl('https://acme.com/careers?gh_jid=4458213')).toBe('4458213');
    expect(postingIdFromUrl('https://jobs.lever.co/acme/3f9c1e2a-7b4d-4c1e-9a2b-1234567890ab')).toBe('3f9c1e2a');
    expect(postingIdFromUrl('https://jobs.ashbyhq.com/acme/3f9c1e2a-7b4d-4c1e-9a2b-1234567890ab/application')).toBe('3f9c1e2a');
    expect(postingIdFromUrl('https://jobs.smartrecruiters.com/Acme/743999123456789-devops-engineer')).toBe('743999123456789');
    expect(postingIdFromUrl('https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Pune/DevOps-Engineer_R-104522')).toBe('R-104522');
    expect(postingIdFromUrl('https://www.linkedin.com/jobs/view/devops-engineer-at-acme-3987654321/')).toBe('3987654321');
    expect(postingIdFromUrl('https://www.linkedin.com/jobs/collections/recommended/?currentJobId=3987654321')).toBe('3987654321');
    expect(postingIdFromUrl('https://www.naukri.com/job-listings-devops-engineer-acme-pune-3-to-6-years-041224500123')).toBe('041224500123');
    // Company career sites that keep the ID in the path.
    expect(postingIdFromUrl('https://careers.fisglobal.com/us/en/job/JR0310656/Platform-Enablement-Engineer')).toBe('JR0310656');
    expect(postingIdFromUrl('https://ice.jibeapply.com/jobs/13492')).toBe('13492');
    expect(postingIdFromUrl('https://jobs.comcast.com/job/chennai/engineer-2-devops/45483/103981485168')).toBe('103981485168');
    expect(postingIdFromUrl('https://careers.example.com/jobs/engineer-2-devops-in-2026')).toBeNull();
    expect(postingIdFromUrl('https://acme.com/careers/devops')).toBeNull();
    expect(postingIdFromUrl('not a url')).toBeNull();
  });

  it('tells the same posting from a different one with the same title', () => {
    const text = 'DevOps Engineer at Acme. Run our Kubernetes platform.';
    const a = postingIdentity({ company: 'Acme', jobUrl: 'https://boards.greenhouse.io/acme/jobs/1?utm_source=linkedin', jobText: text });
    // The same link without tracking, or the same text with different spacing, is the same posting.
    expect(samePosting(a, postingIdentity({ company: 'Acme', jobUrl: 'https://boards.greenhouse.io/acme/jobs/1', jobText: 'other text' }))).toBe(true);
    expect(samePosting(a, postingIdentity({ company: 'Acme Inc', jobUrl: null, jobText: `  ${text.replace(/ /g, '  ')}` }))).toBe(true);
    // The same company with the same ID found another way (the ATS link vs the text) is the same posting.
    expect(samePosting(a, postingIdentity({ company: 'ACME', jobUrl: null, jobText: 'Job ID: 1 … something else' }))).toBe(false);
    const b = postingIdentity({ company: 'Acme', jobUrl: null, jobText: 'Different text. Job ID: 1234' });
    expect(samePosting(b, postingIdentity({ company: 'Acme Ltd', jobUrl: 'https://boards.greenhouse.io/acme/jobs/1234', jobText: 'More text' }))).toBe(true);
    // An ID alone is not enough across companies, and another posting for the same title is a different posting.
    expect(samePosting(b, postingIdentity({ company: 'Globex', jobUrl: null, jobText: 'Job ID: 1234 at Globex' }))).toBe(false);
    expect(samePosting(a, postingIdentity({ company: 'Acme', jobUrl: 'https://boards.greenhouse.io/acme/jobs/2', jobText: 'DevOps Engineer at Acme. Run our data platform.' }))).toBe(false);
  });

  it('compares links without tracking, fragments or case', () => {
    expect(normalizedJobUrl('https://www.Acme.com/Jobs/1/?utm_campaign=x&ref=li#apply')).toBe('acme.com/jobs/1');
    expect(normalizedJobUrl(null)).toBeNull();
  });
});

describe('the suit folder on each system', () => {
  it('takes a full path or one from the home folder, and nothing relative', () => {
    expect(expandFolder('~/Documents/Suits', '/Users/me')).toBe('/Users/me/Documents/Suits');
    expect(expandFolder('/Volumes/Work/Suits/', '/Users/me')).toBe('/Volumes/Work/Suits');
    expect(() => expandFolder('Documents/Suits', '/Users/me')).toThrow(/full path/);
  });

  it('opens Finder with the resume selected, File Explorer, or the Linux file manager, without a shell', () => {
    expect(revealCommand('darwin', '/s/Acme/Role', '/s/Acme/Role/R.pdf')).toEqual({ command: 'open', args: ['-R', '/s/Acme/Role/R.pdf'] });
    expect(revealCommand('darwin', '/s/Acme/Role', null)).toEqual({ command: 'open', args: ['/s/Acme/Role'] });
    expect(revealCommand('win32', 'C:\\s\\Acme', 'C:\\s\\Acme\\R.pdf')).toEqual({ command: 'explorer.exe', args: ['C:\\s\\Acme'] });
    expect(revealCommand('linux', '/s/Acme', '/s/Acme/R.pdf')).toEqual({ command: 'xdg-open', args: ['/s/Acme'] });
  });
});
