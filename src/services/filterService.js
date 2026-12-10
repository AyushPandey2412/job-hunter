const config = require('../config');
const profile = config.profile;
const citySettings = require('./citySettings');

function escaped(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function includesPhrase(text, phrases) {
  const lower = text.toLowerCase();
  return (phrases || []).find(value => {
    const phrase = String(value);
    if (/^[A-Z]{2,3}$/.test(phrase)) {
      return new RegExp(`(?:^|[^a-z0-9])${escaped(phrase)}(?:$|[^a-z0-9])`, 'i').test(text);
    }
    return lower.includes(phrase.toLowerCase());
  });
}

function includesWord(text, value) {
  const words = String(value).split(/[^a-z0-9]+/i).filter(Boolean);
  if (!words.length) return false;
  const phrase = words.map(escaped).join('[^a-z0-9]*');
  return new RegExp(`(?:^|[^a-z0-9])${phrase}(?:$|[^a-z0-9])`, 'i').test(text);
}

class FilterService {
  locationText(job) {
    return [
      job.location, job.candidate_required_location, job.locationRestrictions, job.jobGeo,
      job.locationsText, job.country, job.countryCode,
      Array.isArray(job.additionalLocations) ? job.additionalLocations.join(' ') : ''
    ].filter(Boolean).join(' | ');
  }

  checkExperience(title, snippet) {
    const titleText = title || '';
    const text = `${titleText} ${snippet || ''}`.toLowerCase();
    for (const term of profile.experience.rejectedTerms) {
      // Seniority words in descriptions can refer to teammates or company structure;
      // only reject them when they describe the job title itself.
      if (includesWord(titleText, term)) {
        return { allowed: false, expLabel: 'Excluded seniority', reason: `Excluded by term: ${term}` };
      }
    }

    const patterns = [
      /\b(?:experience|professional|minimum|required|at least)\s*(?:of\s*)?[:\-]?\s*(\d{1,2})(?:\s*[-–—]|\s+to\s+)(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/gi,
      /\b(?:experience|professional|minimum|required|at least)\s*(?:of\s*)?[:\-]?\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/gi,
      /\b(\d{1,2})(?:\s*[-–—]|\s+to\s+)(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b[^.;\n]{0,80}?\b(?:experience|professional|required|minimum)\b/gi,
      /\b(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b[^.;\n]{0,80}?\b(?:experience|professional|required|minimum)\b/gi
    ];
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const minimum = Number(match[1]);
        const upper = Number(match[2] || match[1]);
        if (minimum > profile.experience.maximumYears || upper > profile.experience.maximumYears) {
          return { allowed: false, expLabel: `${minimum}-${upper} years`, reason: `Requires more than ${profile.experience.maximumYears} years` };
        }
      }
    }

    if (/\b(fresher|entry level|graduate|trainee|intern|junior|jr\.?|associate|sde[- ]?1|sde i)\b/i.test(text)) {
      return { allowed: true, expLabel: '0-3 years', reason: 'Matched early-career evidence' };
    }
    return { allowed: true, expLabel: 'Experience not specified', reason: 'No explicit senior requirement' };
  }

  evaluate(job) {
    const title = job.title || '';
    const snippet = (job.snippet || '').slice(0, 600);
    const description = `${title} ${snippet}`.toLowerCase();
    const locationText = this.locationText(job);
    const eligibilityText = `${locationText} | ${snippet}`;
    const aiTitle = /\b(?:ai|gen(?:erative)? ai|llm|machine learning|mlops|python|fastapi|rag|langchain)\b/i.test(title);
    const track = job.track === 'ai_python' || job.track === 'fullstack'
      ? job.track
      : aiTitle ? 'ai_python' : 'fullstack';

    const exp = this.checkExperience(title, snippet);
    if (!exp.allowed) return { matched: false, reason: `Excluded by experience: ${exp.reason}`, experienceLevel: exp.expLabel };

    const rejectedRoleTerm = (profile.experience.rejectedTerms || []).find(term =>
      includesWord(title, term) && ['Senior', 'Lead', 'Staff', 'Principal', 'Architect', 'Manager', 'Director', 'Head', 'VP'].includes(term));
    if (rejectedRoleTerm) return { matched: false, reason: `Excluded senior role: ${rejectedRoleTerm}`, experienceLevel: exp.expLabel };

    const blockedTitle = (profile.blockedTitleTerms || []).find(term => includesWord(title, term));
    if (blockedTitle) return { matched: false, reason: `Excluded role: ${blockedTitle}`, experienceLevel: exp.expLabel };

    const blockedAiRole = (profile.blockedAiRoles || []).find(term => includesPhrase(description, [term]));
    if (blockedAiRole && !['research scientist', 'applied scientist'].includes(blockedAiRole)) {
      return { matched: false, reason: `Excluded AI role: ${blockedAiRole}`, experienceLevel: exp.expLabel };
    }
    if (/research scientist|applied scientist/i.test(description) &&
        /\b(?:ph\.?\s*d|doctorate|master'?s)\b.{0,60}\b(?:required|minimum|must have|mandatory)\b|\b(?:required|minimum|must have|mandatory)\b.{0,60}\b(?:ph\.?\s*d|doctorate|master'?s)\b/i.test(description)) {
      return { matched: false, reason: 'Excluded AI research role requiring advanced degree', experienceLevel: exp.expLabel };
    }

    const targetRoles = track === 'ai_python' ? profile.aiTargetRoles || [] : profile.targetRoles;
    if (!targetRoles.some(role => includesWord(title, role) || includesWord(description, role))) {
      return { matched: false, reason: 'Role outside target roles', experienceLevel: exp.expLabel };
    }

    for (const stack of profile.blockedStacks) {
      if (stack === 'Spring' && /\bspring boot\b|\bspring\b/i.test(description)) {
        return { matched: false, reason: `Excluded blocked stack: ${stack}`, experienceLevel: exp.expLabel };
      }
      if (stack === 'Java-only' && /\bjava\b/i.test(description) && !/\b(?:javascript|node\.?js|react|typescript)\b/i.test(description)) {
        return { matched: false, reason: 'Excluded blocked stack: Java', experienceLevel: exp.expLabel };
      }
      if (stack === '.NET' && /(?:^|[^a-z0-9])(?:\.net|dotnet)(?:$|[^a-z0-9])/i.test(description)) {
        return { matched: false, reason: 'Excluded blocked stack: .NET', experienceLevel: exp.expLabel };
      }
      if (stack === 'C#' && /(?:^|[^a-z0-9])c#(?:$|[^a-z0-9])/i.test(description)) {
        return { matched: false, reason: 'Excluded blocked stack: C#', experienceLevel: exp.expLabel };
      }
      if (stack === 'PHP-only' && /\bphp\b/i.test(description) && !/\b(?:javascript|node\.?js|react|typescript|python)\b/i.test(description)) {
        return { matched: false, reason: 'Excluded blocked stack: PHP-only', experienceLevel: exp.expLabel };
      }
      if (!['Java-only', 'Spring', 'C#'].includes(stack) && includesWord(description, stack)) {
        return { matched: false, reason: `Excluded blocked stack: ${stack}`, experienceLevel: exp.expLabel };
      }
    }

    const allowedCity = citySettings.match(locationText, true);
    const isRemote = !!(job.isRemote || job.remote || /\bremote\b|\bwork from home\b|\bwfh\b/i.test(`${locationText} ${job.workType || ''}`));
    let normalizedLocation = '';
    let cityId = null;
    let cityPriority = 0;

    if (isRemote) {
      const foreignOnly = includesPhrase(eligibilityText, profile.locations.remoteRejectedPhrases);
      if (foreignOnly) {
        return { matched: false, reason: `Foreign-only location or eligibility: ${foreignOnly}`, experienceLevel: exp.expLabel };
      }
      const allowedRemote = includesPhrase(eligibilityText, profile.locations.remoteAllowedPhrases);
      if (!allowedRemote) {
        return { matched: false, reason: 'Remote role does not explicitly allow India/APAC/Asia/worldwide', experienceLevel: exp.expLabel };
      }
      normalizedLocation = 'India-remote';
      cityId = 'remote';
    } else if (allowedCity) {
      normalizedLocation = allowedCity.name;
      cityId = allowedCity.id;
      cityPriority = allowedCity.priority;
    } else {
      return { matched: false, reason: `Location outside enabled target cities or India: ${job.location || 'Unspecified'}`, experienceLevel: exp.expLabel };
    }

    if (job.postedAt) {
      const posted = new Date(job.postedAt);
      if (!Number.isNaN(posted.getTime())) {
        const ageDays = (Date.now() - posted.getTime()) / 86400000;
        const maxAgeHours = profile.freshness?.max_hours || profile.freshnessDays * 24;
        if (ageDays * 24 > maxAgeHours) return { matched: false, reason: `Older than ${maxAgeHours / 24} days`, experienceLevel: exp.expLabel };
      }
    }

    const textSalary = `${job.salary || ''} ${snippet}`;
    if (profile.salary.rejectUnpaid && /\bunpaid\b|\bvoluntary\b/i.test(textSalary)) {
      return { matched: false, reason: 'Unpaid role', experienceLevel: exp.expLabel };
    }
    if (profile.salary.rejectFeeCharging && /\b(pay|fee|deposit).*(to apply|to join|for placement)|placement fee/i.test(textSalary)) {
      return { matched: false, reason: 'Fee-charging role', experienceLevel: exp.expLabel };
    }
    const lpaMatch = textSalary.match(/(\d+(?:\.\d+)?)\s*(?:lpa|lakhs?\s*(?:per\s*annum|p\.?a\.?)|₹\s*lakhs?)/i);
    if (lpaMatch && Number(lpaMatch[1]) < profile.salary.minimumLpa) {
      return { matched: false, reason: 'Salary clearly below 5 LPA', experienceLevel: exp.expLabel };
    }

    const weightedKeywords = track === 'ai_python'
      ? profile.aiWeightedKeywords || []
      : profile.weightedKeywords;
    const matchedSkills = weightedKeywords.filter(keyword => includesWord(description, keyword));
    const skillGaps = track === 'ai_python'
      ? (profile.skillsLearning || []).filter(skill => includesPhrase(description, [skill]) ||
        (skill === 'LLM APIs' && /\b(?:llm|openai|anthropic)\b/i.test(description)) ||
        (skill === 'prompt engineering' && /\bprompt(?:s|ing)?\b/i.test(description)))
      : [];
    let score = 20;
    if (targetRoles.some(role => includesWord(title, role))) score += 25;
    if (normalizedLocation === 'India-remote' || allowedCity) score += 20;
    score += Math.min(35, matchedSkills.length * 5);
    if (exp.expLabel !== 'Experience not specified') score += 10;
    if (job.postedAt) score += 5;
    score = Math.min(100, score);
    const confirmedMatches = (profile.confirmedSkills || []).filter(skill => includesWord(description, skill));
    const combinedAiFit = track === 'ai_python' && confirmedMatches.some(skill =>
      ['Node.js', 'React', 'TypeScript', 'Redis', 'PostgreSQL'].includes(skill)) &&
      /\b(?:ai|llm|openai|generative|rag|langchain|python)\b/i.test(description);
    const label = track === 'ai_python'
      ? combinedAiFit ? 'best fit' : skillGaps.length > 2 ? 'stretch' : 'good fit'
      : 'good fit';

    return {
      matched: true,
      score,
      track,
      label,
      isRemote,
      normalizedLocation,
      cityId,
      cityPriority,
      experienceLevel: exp.expLabel,
      matchedSkills,
      skillGaps,
      reason: 'Meets search-only profile'
    };
  }

  assess(job) {
    const result = this.evaluate(job);
    const reasons = result.matchedSkills?.length ? [`Skills: ${result.matchedSkills.join(', ')}`] : [];
    if (result.normalizedLocation) reasons.push(`Location: ${result.normalizedLocation}`);
    if (result.experienceLevel) reasons.push(`Experience: ${result.experienceLevel}`);
    return {
      ...result,
      matchQuality: result.matched ? (result.score >= 70 ? 'strong' : 'possible') : 'excluded',
      track: result.track,
      label: result.label,
      skillGaps: result.skillGaps || [],
      matchReasons: result.matched ? reasons : [result.reason],
      review: false
    };
  }
}

module.exports = new FilterService();
