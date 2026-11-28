// The floating bar: Today, Radar, Alfred's on/off switch, Week, You.
import { bottomBar } from './kit.js';

const TABS = [['today', 'Today', 'home'], ['radar', 'Radar', 'radar'], ['week', 'Week', 'calendar'], ['you', 'You', 'you']];
/** Pages reached from a tab light that tab. */
const UNDER = { session: 'today', activity: 'you', rules: 'you' };

export const navBar = (route, killed, toggle) => bottomBar(TABS, UNDER[route] ?? route, !killed, toggle);
