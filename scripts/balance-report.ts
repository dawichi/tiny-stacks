/**
 * Prints the challenge balance report (a Markdown table) from real deploy runs of every level's
 * reference boards. Paste the output into docs/gameplay/challenges.md after changing levels or the engine.
 *
 *   bun run balance:report
 */
import { balanceReport, evaluateLevel } from '../src/app/core/challenges/balance';
import { CHALLENGE_DEFINITIONS } from '../src/app/core/challenges/challenge-definitions';

console.log(balanceReport(CHALLENGE_DEFINITIONS.map(evaluateLevel)));
