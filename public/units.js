// Ingredient quantity parsing, scaling and US <-> metric conversion. Runs in the browser, no AI.

const FRAC = { '½': 1 / 2, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 1 / 4, '¾': 3 / 4, '⅕': 1 / 5, '⅖': 2 / 5, '⅗': 3 / 5, '⅘': 4 / 5, '⅙': 1 / 6, '⅚': 5 / 6, '⅛': 1 / 8, '⅜': 3 / 8, '⅝': 5 / 8, '⅞': 7 / 8 };
const FR = Object.keys(FRAC).join('');
const NUM = `(?:\\d+\\s+\\d+\\s*\\/\\s*\\d+|\\d+\\s*\\/\\s*\\d+|\\d+\\s*[${FR}]|\\d+(?:[.,]\\d+)?|[${FR}])`;
const QTY_RE = new RegExp(`^\\s*(${NUM})(?:\\s*(?:-|–|to)\\s*(${NUM}))?`);

// unit -> [kind, factor to base (ml or g), canonical label]
const UNITS = [
  [/^(?:teaspoons?|tsps?\.?)(?=\s|$|\b)/i, 'v', 4.92892, 'tsp'],
  [/^(?:tablespoons?|tbsps?\.?|tbs\.?|tbl\.?)(?=\s|$|\b)/i, 'v', 14.7868, 'tbsp'],
  [/^t(?=\s)/, 'v', 4.92892, 'tsp'],
  [/^T(?=\s)/, 'v', 14.7868, 'tbsp'],
  [/^(?:fluid ounces?|fl\.?\s?oz\.?)\b/i, 'v', 29.5735, 'fl oz'],
  [/^(?:cups?|c\.)(?=\s|$|\b)/i, 'v', 236.588, 'cup'],
  [/^(?:pints?|pt\.?)\b/i, 'v', 473.176, 'pint'],
  [/^(?:quarts?|qt\.?)\b/i, 'v', 946.353, 'quart'],
  [/^(?:gallons?|gal\.?)\b/i, 'v', 3785.41, 'gallon'],
  [/^(?:millilit(?:er|re)s?|mls?)\b/i, 'v', 1, 'ml'],
  [/^(?:centilit(?:er|re)s?|cl)\b/i, 'v', 10, 'cl'],
  [/^(?:decilit(?:er|re)s?|dl)\b/i, 'v', 100, 'dl'],
  [/^(?:lit(?:er|re)s?|l)\b/i, 'v', 1000, 'l'],
  [/^(?:milligrams?|mg)\b/i, 'm', 0.001, 'mg'],
  [/^(?:kilograms?|kilos?|kgs?)\b/i, 'm', 1000, 'kg'],
  [/^(?:grams?|gr?)\b/i, 'm', 1, 'g'],
  [/^(?:ounces?|oz\.?)\b/i, 'm', 28.3495, 'oz'],
  [/^(?:pounds?|lbs?\.?)\b/i, 'm', 453.592, 'lb'],
];
const US_UNITS = new Set(['tsp', 'tbsp', 'fl oz', 'cup', 'pint', 'quart', 'gallon', 'oz', 'lb']);

export function toNumber(s) {
  s = String(s).trim().replace(',', '.');
  let m;
  if ((m = s.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/))) return +m[1] + m[2] / m[3];
  if ((m = s.match(/^(\d+)\s*\/\s*(\d+)$/))) return m[2] > 0 ? m[1] / m[2] : NaN;
  if ((m = s.match(new RegExp(`^(\\d+)\\s*([${FR}])$`)))) return +m[1] + FRAC[m[2]];
  if (FRAC[s] != null) return FRAC[s];
  return parseFloat(s);
}

export function parseIngredient(line) {
  const text = String(line ?? '');
  const m = text.match(QTY_RE);
  if (!m) return { qty: null, qty2: null, unit: null, rest: text, raw: text };
  const qty = toNumber(m[1]);
  const qty2 = m[2] ? toNumber(m[2]) : null;
  let rest = text.slice(m[0].length);
  let unit = null;
  const trimmed = rest.replace(/^\s*-?\s*/, '');
  for (const [re, kind, factor, label] of UNITS) {
    const um = trimmed.match(re);
    if (um) {
      unit = { kind, factor, label };
      rest = trimmed.slice(um[0].length).replace(/^\.?/, '');
      break;
    }
  }
  return { qty, qty2, unit, rest, raw: text };
}

const NICE = [[0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'], [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞'], [1, '']];

export function formatQty(n, style = 'fraction') {
  if (n == null || !isFinite(n)) return '';
  if (style === 'decimal') {
    if (n >= 100) return String(Math.round(n / 5) * 5);
    if (n >= 10) return String(Math.round(n));
    return String(Math.round(n * 10) / 10);
  }
  let whole = Math.floor(n);
  const frac = n - whole;
  let best = NICE[0];
  for (const c of NICE) if (Math.abs(c[0] - frac) < Math.abs(best[0] - frac)) best = c;
  if (best[0] === 1) { whole += 1; best = NICE[0]; }
  if (n >= 10) return String(Math.round(n));
  if (!whole && !best[1]) return n > 0 ? '⅛' : '0';
  return `${whole || ''}${best[1]}` || '0';
}

function bestUS(kind, base) {
  if (kind === 'm') {
    const oz = base / 28.3495;
    return oz >= 16 ? [base / 453.592, 'lb'] : [oz, 'oz'];
  }
  const ml = base;
  if (ml >= 59) return [ml / 236.588, 'cup'];
  if (ml >= 14) return [ml / 14.7868, 'tbsp'];
  return [ml / 4.92892, 'tsp'];
}

function bestMetric(kind, base) {
  if (kind === 'm') return base >= 1000 ? [base / 1000, 'kg'] : [base, 'g'];
  return base >= 1000 ? [base / 1000, 'l'] : [base, 'ml'];
}

function plural(label, n) {
  if (['cup', 'pint', 'quart', 'gallon'].includes(label) && n > 1.01) return label + 's';
  return label;
}

// system: 'original' | 'us' | 'metric'
export function transformIngredient(line, factor = 1, system = 'original') {
  if (String(line).startsWith('## ')) return line;
  const p = parseIngredient(line);
  if (p.qty == null || !isFinite(p.qty)) return line;
  let q1 = p.qty * factor;
  let q2 = p.qty2 != null ? p.qty2 * factor : null;
  let label = p.unit?.label ?? null;
  let style = 'fraction';
  if (p.unit && system !== 'original') {
    const isUS = US_UNITS.has(p.unit.label);
    if ((system === 'metric' && isUS) || (system === 'us' && !isUS)) {
      const conv = system === 'metric' ? bestMetric : bestUS;
      const [a, l] = conv(p.unit.kind, q1 * p.unit.factor);
      if (q2 != null) q2 = (q2 * p.unit.factor) / ((q1 * p.unit.factor) / a); // same target unit as q1
      q1 = a;
      label = l;
    }
  }
  if (label && !US_UNITS.has(label)) style = 'decimal';
  const qtyText = formatQty(q1, style) + (q2 != null ? `–${formatQty(q2, style)}` : '');
  const unitText = label ? ' ' + plural(label, q2 ?? q1) : '';
  const rest = p.rest.match(/^\s/) || !p.rest ? p.rest : ' ' + p.rest;
  return `${qtyText}${unitText}${rest}`.replace(/\s+/g, ' ').trim();
}

// Convert oven temperatures inside step text.
export function transformStep(text, system = 'original') {
  if (system === 'original') return text;
  return String(text).replace(/(\d{2,3})\s*(?:°\s*|degrees?\s*)?(F|C|Fahrenheit|Celsius)\b/gi, (m, num, u) => {
    const isF = /^f/i.test(u);
    if (system === 'metric' && isF) return `${Math.round(((+num - 32) * 5) / 9 / 5) * 5}°C`;
    if (system === 'us' && !isF) return `${Math.round(((+num * 9) / 5 + 32) / 5) * 5}°F`;
    return m;
  });
}
