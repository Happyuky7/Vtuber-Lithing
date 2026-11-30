import type { Locale } from './settings';

/**
 * Language flags as inline SVG (the same drawings as the website's Flags.tsx): emoji flags do
 * not render on Windows. 3:2 box with rounded corners; each call gets its own clip id.
 */
let next = 0;

function frame(body: string): string {
  const clip = `flag-clip-${next++}`;
  return `<svg class="flag" viewBox="0 0 30 20" aria-hidden="true"><clipPath id="${clip}"><rect width="30" height="20" rx="2.5"/></clipPath><g clip-path="url(#${clip})">${body}</g></svg>`;
}

const star = 'M0.000 -1.000L0.225 -0.309L0.951 -0.309L0.363 0.118L0.588 0.809L0.000 0.382L-0.588 0.809L-0.363 0.118L-0.951 -0.309L-0.225 -0.309z';

function korea(): string {
  const bars = (pattern: string) => [0, 1, 2].map((row) => pattern[row] === '1'
    ? `<rect x="-2.5" y="${-2.4 + row * 1.8}" width="5" height="1.2"/>`
    : `<rect x="-2.5" y="${-2.4 + row * 1.8}" width="2.2" height="1.2"/><rect x="0.3" y="${-2.4 + row * 1.8}" width="2.2" height="1.2"/>`).join('');
  const trigram = (x: number, y: number, angle: number, pattern: string) => `<g transform="translate(${x} ${y}) rotate(${angle})">${bars(pattern)}</g>`;
  return '<rect width="30" height="20" fill="#fff"/>'
    + '<g transform="rotate(33.69 15 10)"><path d="M10 10a5 5 0 0 1 10 0a2.5 2.5 0 0 1-5 0a2.5 2.5 0 0 0-5 0z" fill="#CD2E3A"/><path d="M10 10a5 5 0 0 0 10 0a2.5 2.5 0 0 0-5 0a2.5 2.5 0 0 1-5 0z" fill="#0047A0"/></g>'
    + `<g fill="#000">${trigram(6.7, 4.5, -56.31, '111')}${trigram(23.3, 15.5, -56.31, '000')}${trigram(23.3, 4.5, 56.31, '010')}${trigram(6.7, 15.5, 56.31, '101')}</g>`;
}

const bodies: Record<Locale, () => string> = {
  en: () => {
    const half = `flag-half-${next++}`;
    return `<clipPath id="${half}"><path d="M15 10h15v10zM15 10v10H0zM15 10H0V0zM15 10V0h15z"/></clipPath><rect width="30" height="20" fill="#012169"/><path d="M0 0l30 20M30 0L0 20" stroke="#fff" stroke-width="4"/><path d="M0 0l30 20M30 0L0 20" stroke="#C8102E" stroke-width="2.4" clip-path="url(#${half})"/><path d="M15 0v20M0 10h30" stroke="#fff" stroke-width="6.5"/><path d="M15 0v20M0 10h30" stroke="#C8102E" stroke-width="4"/>`;
  },
  es: () => '<rect width="30" height="20" fill="#AA151B"/><rect y="5" width="30" height="10" fill="#F1BF00"/>',
  pt: () => '<rect width="30" height="20" fill="#009C3B"/><path d="M15 2.2L27.6 10 15 17.8 2.4 10z" fill="#FFDF00"/><circle cx="15" cy="10" r="4.6" fill="#002776"/><path d="M10.6 9.1c3-.9 6.3-.6 8.9.9" stroke="#fff" stroke-width="0.8" fill="none"/>',
  fr: () => '<rect width="30" height="20" fill="#fff"/><rect width="10" height="20" fill="#002654"/><rect x="20" width="10" height="20" fill="#CE1126"/>',
  de: () => '<rect width="30" height="20" fill="#FFCE00"/><rect width="30" height="13.34" fill="#DD0000"/><rect width="30" height="6.67" fill="#000"/>',
  it: () => '<rect width="30" height="20" fill="#fff"/><rect width="10" height="20" fill="#009246"/><rect x="20" width="10" height="20" fill="#CE2B37"/>',
  ru: () => '<rect width="30" height="20" fill="#D52B1E"/><rect width="30" height="13.34" fill="#0039A6"/><rect width="30" height="6.67" fill="#fff"/>',
  ja: () => '<rect width="30" height="20" fill="#fff"/><circle cx="15" cy="10" r="6" fill="#BC002D"/>',
  ko: korea,
  'zh-CN': () => `<rect width="30" height="20" fill="#EE1C25"/><g fill="#FFFF00"><path d="${star}" transform="translate(5 5) scale(3)"/><path d="${star}" transform="translate(10 2) rotate(239)"/><path d="${star}" transform="translate(12 4) rotate(262)"/><path d="${star}" transform="translate(12 7) rotate(-74)"/><path d="${star}" transform="translate(10 9) rotate(-51)"/></g>`
};

/** The flag for a locale code, or '' for an unknown one. */
export function flagSvg(locale: string): string {
  const body = bodies[locale as Locale];
  return body ? frame(body()) : '';
}
