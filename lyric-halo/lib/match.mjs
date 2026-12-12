const PARENS = /[（(][^）)]*[）)]|\s*[-–—]\s*(?:live|remix|acoustic|instrumental|伴奏|翻自|cover|feat\..*)$/gi;

export function cleanName(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalize(text) {
  return cleanName(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(PARENS, '')
    .replace(/[\s\-_.·'"“”‘’!?！？,，、:：;；/\\]+/g, '')
    .replace(/[《》【】\[\]()（）]/g, '');
}

function artists(text) {
  return cleanName(text).normalize('NFKC').split(/[/,、&;()]|\s+(?:feat|ft)\.?\s+/i).map(normalize).filter(Boolean);
}

function version(title) {
  const suffix = cleanName(title).normalize('NFKC').split(/[([【]|[-–—]\s*/).slice(1).join(' ');
  if (/\blive\b|现场/i.test(suffix)) return 'live';
  if (/\b(?:karaoke|instrumental)\b|伴奏|纯音乐/i.test(suffix)) return 'instrumental';
  if (/\bremix\b|混音/i.test(suffix)) return 'remix';
  if (/\bcover\b|翻唱|翻自/i.test(suffix)) return 'cover';
  if (/\bacoustic\b|不插电/i.test(suffix)) return 'acoustic';
  return '';
}

export function scoreCandidate(want, candidate) {
  const wantTitle = normalize(want.title);
  const gotTitle = normalize(candidate.title);
  const wantArtist = normalize(want.artist);
  const gotArtist = normalize(candidate.artist);
  if (!wantTitle || !gotTitle) return 0;

  let titleScore = 0;
  if (wantTitle === gotTitle) titleScore = 1;
  else if (gotTitle.includes(wantTitle) || wantTitle.includes(gotTitle)) {
    titleScore = Math.min(wantTitle.length, gotTitle.length) / Math.max(wantTitle.length, gotTitle.length);
  } else return 0;

  let artistScore = 0.5;
  if (wantArtist && gotArtist) {
    if (wantArtist === gotArtist) artistScore = 1;
    else {
      const expected = artists(want.artist);
      const found = artists(candidate.artist);
      const shared = expected.filter(name => found.includes(name)).length;
      if (!shared) return 0;
      artistScore = shared === Math.max(expected.length, found.length) ? 1 : 0.9;
    }
  } else if (!wantArtist) {
    artistScore = 0.7;
  }

  let score = titleScore * 0.72 + artistScore * 0.24;
  const wantAlbum = normalize(want.album);
  const gotAlbum = normalize(candidate.album);
  if (wantAlbum && gotAlbum) {
    if (wantAlbum === gotAlbum) score += 0.05;
    else if (wantAlbum.includes(gotAlbum) || gotAlbum.includes(wantAlbum)) score += 0.025;
    else score -= 0.03;
  }
  const requested = version(want.title);
  const offered = version(candidate.title);
  if (requested !== offered) {
    if (requested === 'instrumental' || offered === 'instrumental') return 0;
    score -= 0.2;
  }
  if (want.durationMs > 0 && candidate.durationMs > 0) {
    const delta = Math.abs(want.durationMs - candidate.durationMs);
    if (delta <= 5000) score += 0.06;
    else if (delta > 25000) score -= 0.12;
  }
  return Math.max(0, Math.min(1, score));
}

export function pickBest(want, candidates, threshold = 0.62) {
  let best = null;
  let bestScore = 0;
  for (const candidate of candidates) {
    const score = scoreCandidate(want, candidate);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return bestScore >= threshold ? { ...best, matchScore: Number(bestScore.toFixed(3)) } : null;
}
