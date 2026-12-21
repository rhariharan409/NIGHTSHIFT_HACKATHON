import type {Finding} from './common.js'
export function protectionPolicy(key: string, green: boolean, killed: string[], survived: string[]): Finding[] {
    if (!green) return [];
    const uniqueIntersection = Array.from(new Set(killed.filter(id => survived.includes(id))));
    return uniqueIntersection.length ? [
        {
            title: `Mutant losses for ${key}`,
            evidence: `Lost mutants: ${uniqueIntersection.join(', ')} (count: ${uniqueIntersection.length})`,
            action: `Restore precise assertions and rerun those mutants`,
            key
        }
    ] : [];
}
