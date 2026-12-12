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
    .toLowerCase()
    .replace(PARENS, '')
    .replace(/[\s\-_.·'"“”‘’!?！？,，、:：;；/\\]+/g, '')
    .replace(/[《》【】\[\]()（）]/g, '');
}

function overlap(a, b) {
  const setA = new Set(a.split(/[/,，、&\s]+/).map(normalize).filter(Boolean));
  const setB = new Set(b.split(/[/,，、&\s]+/).map(normalize).filter(Boolean));
  if (!setA.size || !setB.size) return 0;
  let hit = 0;
  for (const token of setA) if (setB.has(token)) hit++;
  return hit / Math.max(setA.size, setB.size);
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
  } else {
    titleScore = overlap(wantTitle, gotTitle) * 0.8;
  }

  let artistScore = 0.5;
  if (wantArtist && gotArtist) {
    if (wantArtist === gotArtist) artistScore = 1;
    else if (gotArtist.includes(wantArtist) || wantArtist.includes(gotArtist)) artistScore = 0.9;
    else artistScore = overlap(wantArtist, gotArtist) * 0.6;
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
  const versionHint = /(?:live|remix|cover|伴奏|纯音乐|童声|翻唱|抖音|现场|instrumental|karaoke)/i;
  if (versionHint.test(String(candidate.title || '')) && !versionHint.test(String(want.title || ''))) score -= 0.06;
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
