const { test } = require('node:test');
const assert = require('node:assert/strict');
const filter = require('./services/filterService');

const base = {
  title: 'Full Stack Developer',
  location: 'Mumbai',
  snippet: 'Node.js, React, TypeScript, PostgreSQL',
  postedAt: new Date().toISOString()
};

const cases = [
  ['Mumbai React job', { ...base }, true],
  ['Navi Mumbai Node job', { ...base, location: 'Navi Mumbai, India' }, true],
  ['Thane MERN job', { ...base, location: 'Thane', title: 'MERN Developer' }, true],
  ['India onsite outside allowed city', { ...base, location: 'Bangalore, India' }, false],
  ['India remote', { ...base, location: 'Remote - India', isRemote: true }, true],
  ['APAC remote', { ...base, location: 'Remote', candidate_required_location: 'India or APAC' }, true],
  ['Asia remote', { ...base, location: 'Remote - Asia', isRemote: true }, true],
  ['Worldwide remote', { ...base, location: 'Worldwide', isRemote: true }, true],
  ['Anywhere remote', { ...base, location: 'Anywhere', isRemote: true }, true],
  ['Global remote', { ...base, location: 'Global', isRemote: true }, true],
  ['US remote', { ...base, location: 'Remote - US only', isRemote: true }, false],
  ['USA remote', { ...base, location: 'Remote USA', isRemote: true }, false],
  ['Canada remote', { ...base, location: 'Remote - Canada', isRemote: true }, false],
  ['UK remote', { ...base, location: 'Remote UK', isRemote: true }, false],
  ['Europe remote', { ...base, location: 'Remote Europe', isRemote: true }, false],
  ['EU remote', { ...base, location: 'EU remote', isRemote: true }, false],
  ['EMEA remote', { ...base, location: 'Remote EMEA', isRemote: true }, false],
  ['LATAM remote', { ...base, location: 'LATAM', isRemote: true }, false],
  ['Americas remote', { ...base, location: 'Americas', isRemote: true }, false],
  ['Australia remote', { ...base, location: 'Australia', isRemote: true }, false],
  ['Authorization remote', { ...base, location: 'Remote', snippet: 'Must be authorized to work in the US.', isRemote: true }, false],
  ['Visa remote', { ...base, location: 'Remote', snippet: 'Visa sponsorship required.', isRemote: true }, false],
  ['Timezone remote', { ...base, location: 'Remote - US timezone', isRemote: true }, false],
  ['Nvidia Santa Clara Workday', { ...base, company: 'NVIDIA', title: 'Software Engineer', location: 'Santa Clara, California', locationsText: 'Santa Clara, CA', country: 'United States', isRemote: false }, false],
  ['Workday Mumbai', { ...base, company: 'NVIDIA', title: 'Software Engineer', location: 'Mumbai, India', locationsText: 'Mumbai, India', country: 'India' }, true],
  ['Senior role', { ...base, title: 'Senior Backend Engineer' }, false],
  ['Lead role', { ...base, title: 'Lead Full Stack Engineer' }, false],
  ['Principal role', { ...base, title: 'Principal Software Engineer' }, false],
  ['Manager role', { ...base, title: 'Engineering Manager' }, false],
  ['Java-only role', { ...base, title: 'Java Developer', snippet: 'Java, J2EE, Spring Boot' }, false],
  ['NET role', { ...base, title: '.NET Developer', snippet: 'C#, ASP.NET' }, false],
  ['PHP-only role', { ...base, title: 'PHP Developer', snippet: 'PHP, Laravel' }, false],
  ['SAP role', { ...base, title: 'SAP Developer', snippet: 'SAP ABAP' }, false],
  ['5 plus years', { ...base, snippet: 'React. 5+ years of experience required.' }, false],
  ['4 to 6 years', { ...base, snippet: 'Required: 4-6 years experience with Node.js.' }, false],
  ['Card experience 5-7 Yrs', { ...base, snippet: 'React. Requires 5-7 Yrs experience.' }, false],
  ['Card experience up to 3 Yrs', { ...base, snippet: 'React. Requires 0-3 Yrs experience.' }, true],
  ['Salary under 5', { ...base, salary: '3 LPA' }, false],
  ['Unpaid', { ...base, salary: 'Unpaid internship' }, false],
  ['Fee charging', { ...base, snippet: 'A placement fee is required to apply.' }, false],
  ['Old job', { ...base, postedAt: '2020-01-01T00:00:00.000Z' }, false],
  ['Unknown salary', { ...base, salary: '' }, true]
];

for (const [name, job, expected] of cases) {
  test(name, () => assert.equal(filter.evaluate(job).matched, expected));
}
