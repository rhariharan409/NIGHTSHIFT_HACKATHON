import { TirionModelProvider } from "./tirion-model-provider.ts";
import { ProviderRegistry } from "@future-agi/omega-core";

async function runTests() {
  const provider = new TirionModelProvider({ id: "tirion-mock", mock: true });
  const registry = new ProviderRegistry().register(provider);
  const fetched = registry.get("tirion-mock");
  if (!fetched) throw Error("Failed to get provider");
  const res = await fetched.generate({
    agent: { id: "a", name: "a", version: "1.0.0", instructions: "" } as any,
    messages: [{ role: "user", content: "test" }],
    tools: [],
    modalities: ["text"]
  });
  if (!res.content) throw Error("No content");
  console.log("Mock provider test passed.");
}

runTests().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
