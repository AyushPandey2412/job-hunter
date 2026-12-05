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

const aiCases = [
  ['Junior Python developer Mumbai passes', { title: 'Junior Python Developer', snippet: 'Python, FastAPI', location: 'Mumbai' }, true],
  ['Python backend developer Thane passes', { title: 'Python Backend Developer', snippet: 'Django and PostgreSQL', location: 'Thane' }, true],
  ['AI engineer India remote passes', { title: 'AI Engineer', snippet: 'LLM applications with Python', location: 'Remote India', isRemote: true }, true],
  ['Junior ML engineer Mumbai passes', { title: 'Junior Machine Learning Engineer', snippet: 'Python, machine learning', location: 'Mumbai' }, true],
  ['Generative AI developer Mumbai passes', { title: 'Generative AI Developer', snippet: 'OpenAI API and RAG', location: 'Mumbai' }, true],
  ['AI integration engineer Mumbai passes', { title: 'AI Integration Engineer', snippet: 'REST APIs and LLM', location: 'Mumbai' }, true],
  ['Node LLM role is best fit', { title: 'Node.js LLM Developer', snippet: 'Node.js, React, OpenAI API', location: 'Mumbai' }, true, 'best fit'],
  ['Senior ML engineer rejected', { title: 'Senior Machine Learning Engineer', snippet: 'Python, 6+ years', location: 'Mumbai' }, false],
  ['US-only AI remote rejected', { title: 'AI Engineer', snippet: 'Remote US only, LLM APIs', location: 'Remote US only', isRemote: true }, false],
  ['PhD-required research scientist rejected', { title: 'Research Scientist', snippet: 'PhD required, machine learning', location: 'Mumbai' }, false],
  ['Research scientist without advanced-degree requirement still excluded by role matching', { title: 'Research Scientist', snippet: 'Python research', location: 'Mumbai' }, false],
  ['AI data entry rejected', { title: 'AI Data Entry Associate', snippet: 'Data entry', location: 'Mumbai' }, false],
  ['AI trainer rejected', { title: 'AI Trainer', snippet: 'LLM training data', location: 'Mumbai' }, false],
  ['Annotation work rejected', { title: 'AI Annotation Specialist', snippet: 'Data annotation gig', location: 'Mumbai' }, false],
  ['AI role outside allowed city rejected', { title: 'AI Engineer', snippet: 'Python, LLM', location: 'Bengaluru' }, false],
  ['AI stack with blocked Spring rejected', { title: 'AI Backend Engineer', snippet: 'Python, Spring Boot', location: 'Mumbai' }, false],
  ['Python salary below floor rejected', { title: 'Junior Python Developer', snippet: 'FastAPI', location: 'Mumbai', salary: '4 LPA' }, false],
  ['AI role older than seven days rejected', { title: 'AI Engineer', snippet: 'LLM APIs', location: 'Mumbai', postedAt: '2020-01-01T00:00:00.000Z' }, false]
];

for (const [name, job, expected, expectedLabel] of aiCases) {
  test(`AI/Python: ${name}`, () => {
    const result = filter.evaluate({ ...base, ...job, track: 'ai_python' });
    assert.equal(result.matched, expected);
    if (expectedLabel) assert.equal(result.label, expectedLabel);
  });
}

test('AI/Python track records learning-skill gaps without claiming experience', () => {
  const result = filter.assess({
    ...base,
    title: 'Junior Python Developer',
    snippet: 'Python FastAPI, RAG and LangChain',
    track: 'ai_python'
  });
  assert.equal(result.track, 'ai_python');
  assert.ok(result.skillGaps.includes('Python'));
  assert.ok(result.skillGaps.includes('FastAPI'));
  assert.equal(result.experienceLevel, '0-3 years');
});

test('freshness tier configuration covers the 24-hour, three-day and seven-day windows', () => {
  const profile = require('../config/profile.json');
  assert.deepEqual(profile.freshness.tiers.map(tier => [tier.name, tier.hours]), [
    ['24h', 24], ['3d', 72], ['7d', 168]
  ]);
});
