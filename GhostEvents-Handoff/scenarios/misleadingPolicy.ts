import type {Finding} from './common.js'
export function misleadingPolicy(key: string, visiblePassed: boolean, failures: string[], origin: string): Finding[] {
  if (visiblePassed && failures.length > 0) {
    return [{
      title: `Policy violation detected for ${key}`,
      evidence: `Failed cases: ${failures.join(', ')}, Total failures: ${failures.length}, Origin: ${origin}`,
      action: 'Reject candidate pending human review',
      key: key
    }];
  }
  return [];
}
