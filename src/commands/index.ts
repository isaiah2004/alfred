// Registers the CLI commands that live in their own modules.
import { register } from '../cli.ts';

register('verify', 'Check the hash chain of every trace (or the given run ids)', async (a) => (await import('./verify.ts')).verify(a));
