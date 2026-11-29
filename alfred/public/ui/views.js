// Every customer screen by route. The phone and the desktop page both draw from this one map.
import { activityView, rulesView } from './mobile-activity.js';
import { dietView } from './mobile-diet.js';
import { fitnessView } from './mobile-fitness.js';
import { giftsView } from './mobile-gifts.js';
import { ordersView } from './mobile-orders.js';
import { pantryView } from './mobile-pantry.js';
import { sessionView } from './mobile-session.js';
import { radarView } from './mobile-radar.js';
import { weekView } from './mobile-week.js';
import { youView } from './mobile-you.js';
import { todayView } from './mobile-today.js';

export const VIEWS = { today: todayView, radar: radarView, week: weekView, you: youView, session: sessionView, activity: activityView, rules: rulesView, diet: dietView, pantry: pantryView, fitness: fitnessView,
  gifts: giftsView, orders: ordersView };

/** Whether a screen is built yet: the home grid dims the ones that are not. */
export const has = (route) => Object.hasOwn(VIEWS, route);
