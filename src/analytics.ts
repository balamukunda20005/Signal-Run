// Google Analytics 4: the Ultrahuman web team's tool, so Signal Run shows up in their dashboards.
// Loaded only when VITE_GA_ID is set at build time; without it every call below does nothing and nothing is loaded.
// Never send names, emails, tokens or run IDs: only page names, counts and game numbers.
// GA4 sets cookies, so Legal decides the privacy wording (and whether a consent banner is needed) before VITE_GA_ID goes live.
const GA_ID: string = import.meta.env.VITE_GA_ID || '';
type Params = Record<string, string | number | boolean>;
let ready = false, lastPage = '';

/** Load gtag.js once. Page views are sent by hand (trackPage), because the game switches sections without loading pages. */
export function initAnalytics() {
  if (!GA_ID || ready) return;
  const w = window as any;
  w.dataLayer = w.dataLayer || [];
  w.gtag = function gtag() { w.dataLayer.push(arguments); };   // gtag needs the arguments object, not an array
  w.gtag('js', new Date());
  w.gtag('config', GA_ID, { send_page_view: false, ...(import.meta.env.DEV ? { debug_mode: true } : {}) });   // dev builds show up in GA4 DebugView
  const s = document.createElement('script');
  s.async = true; s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_ID)}`;
  document.head.append(s);
  ready = true;
}

/** One game event, e.g. track('run_end', { mode: 'compete', score: 7910 }). */
export function track(name: string, params: Params = {}) {
  if (ready) (window as any).gtag('event', name, params);
}

/** A page view for a game section (home, leaderboard, my runs…). Repeats of the same section are skipped. */
export function trackPage(section: string) {
  if (!ready || section === lastPage) return;
  lastPage = section;
  track('page_view', { page_title: `Signal Run · ${section}`, page_location: location.href });   // the full address keeps any utm_ tags for campaign reports
}
