// The floating bar: Home, This week, Alfred's on/off switch, Activity, You.
// Topics (deals, calendar, pantry, …) live in the home grid; the bar keeps the places you return to every visit.
import { bottomBar } from './kit.js';

const TABS = [['today', 'Home', 'home'], ['session', 'This week', 'list'], ['activity', 'Activity', 'pulse'], ['you', 'You', 'you']];
/** Pages reached from a tab light that tab: grid screens light Home, the rules light You. */
const UNDER = { rules: 'you', diet: 'today' };
const TOP = new Set(TABS.map(([id]) => id));

export const navBar = (route, killed, toggle) => bottomBar(TABS, TOP.has(route) ? route : UNDER[route] ?? 'today', !killed, toggle);
