// The job registry: a feature adds its job here by name.
import { cartchurn } from './jobs/cartchurn.ts';
import type { Job } from './runtime.ts';

export const jobs: Record<string, Job> = { cartchurn };
