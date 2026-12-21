import type {Finding} from './common.js'
export function ghostPolicy(key: string, hidden: string[], visible: number, restored: number, failures: string[]): Finding[] {
  if (hidden.length > 0 && restored > visible) {
    return [
      {
        title: "Lost discovery detected",
        evidence: `${hidden.join(' ')} visible: ${visible}, restored: ${restored}, failures: ${failures.join(' ')}`,
        action: "Rename duplicate methods and review failing behavior",
        key
      }
    ];
  }
  return [];
}
