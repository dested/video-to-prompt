import { type Signature } from './signature.js';
/**
 * Per candidate, the cells to leave out (null when none). `times` are the
 * candidates' times, ascending, one per signature.
 */
export declare function chronicOutlines(sigs: Signature[], times: number[]): (Uint8Array | null)[];
