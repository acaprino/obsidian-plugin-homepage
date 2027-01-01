import { moment as hostMoment } from 'obsidian';

// Obsidian 1.8.7 exposes a function, but TypeScript 6 reads its declaration as a module namespace.
export const moment = typeof hostMoment === 'function' ? hostMoment : hostMoment.default;
