// node:test reporter that emits one JSON line per finished test case (not per file, not per suite),
// so that a file which registers no tests cannot masquerade as "1 passed". Authorship: Claude.
export default async function* jsonReporter(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const d = event.data;
    const kind = d.details?.type ?? "test";
    yield JSON.stringify({
      event: event.type === "test:pass" ? "pass" : "fail",
      kind,
      name: d.name,
      nesting: d.nesting,
      file: d.file ?? null,
      skip: d.skip !== undefined && d.skip !== false,
      todo: d.todo !== undefined && d.todo !== false,
      error: event.type === "test:fail" ? String(d.details?.error?.cause?.message ?? d.details?.error?.message ?? "").slice(0, 300) : undefined,
    }) + "\n";
  }
}
