// A small language guess for slide text: Swedish, English, something else, or too little text.
// Slides are short, so common function words decide; å, ä and ö tip the balance towards Swedish.
const words = list => new Set(list.split(' '));
const SV = words(
  'och att det som en på är av för med till den har de inte om ett han men var jag sig från vi så kan man när år säger hon nu ska också efter eller nya bara mer andra vara blir hur vad där alla sina här vilka mycket kommer får finns dem detta hos utan under genom samt sedan våra vår vårt mot ni dessa skulle bli redan måste även inom',
);
const EN = words(
  'the and of to a in is that for it with as on be at by this are or from an we you not have can but your our all they which will more their has was what how about there when also into use using new these than its other who may one if do does each such based',
);

export const LANGUAGES = ['sv', 'en', 'other', 'unknown'];

export function detectLanguage(text = '') {
  const tokens = text.toLowerCase().match(/[\p{L}]+/gu) || [];
  if (tokens.length < 3) return 'unknown';
  let sv = 0,
    en = 0;
  for (const t of tokens) {
    if (SV.has(t)) sv++;
    if (EN.has(t)) en++;
  }
  const accents = (text.match(/[åäöÅÄÖ]/g) || []).length;
  sv += Math.min(accents, tokens.length) * 0.5;
  if (sv === 0 && en === 0) return tokens.length >= 6 ? 'other' : 'unknown';
  if (sv > en * 1.2) return 'sv';
  if (en > sv * 1.2) return 'en';
  return tokens.length >= 6 ? (sv >= en ? 'sv' : 'en') : 'unknown';
}
